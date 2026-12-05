mod markdown;

use mimalloc::MiMalloc;
use napi::bindgen_prelude::{Buffer, Error, Result, Status};
use napi_derive::napi;
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Doc, Options, ReadTxn, StateVector, Transact, Update};

#[global_allocator]
static GLOBAL: MiMalloc = MiMalloc;

#[napi(object)]
pub struct CompactedSnapshotV1 {
  pub state: Buffer,
  pub state_vector: Buffer,
}

#[napi(object)]
pub struct CompactedSnapshotV2 {
  pub state_v2: Buffer,
  pub state_vector: Buffer,
}

fn to_napi_err(prefix: &str, err: impl std::fmt::Display) -> Error {
  Error::new(Status::GenericFailure, format!("{prefix}: {err}"))
}

#[napi]
pub fn native_engine_info() -> String {
  format!("merak-native-collab/yrs ({}-{})", std::env::consts::OS, std::env::consts::ARCH)
}

#[napi]
pub fn validate_update_v1(update: Buffer) -> bool {
  let bytes = update.as_ref();
  if bytes.is_empty() {
    return false;
  }
  Update::decode_v1(bytes).is_ok()
}

#[napi]
pub fn merge_updates_v1(updates: Vec<Buffer>) -> Result<Buffer> {
  if updates.is_empty() {
    return Ok(Buffer::from(vec![0u8, 0u8]));
  }
  if updates.len() == 1 {
    return Ok(Buffer::from(updates[0].as_ref().to_vec()));
  }

  if updates.len() <= 64 {
    let slices: Vec<&[u8]> = updates.iter().map(|b| b.as_ref()).collect();
    let merged = yrs::merge_updates_v1(slices).map_err(|e| to_napi_err("merge_updates_v1", e))?;
    return Ok(Buffer::from(merged));
  }

  // O(N) doc-backed merge for large update arrays avoids quadratic merge overhead.
  let doc = Doc::with_options(Options {
    skip_gc: true,
    ..Options::default()
  });
  let mut txn = doc.transact_mut();
  for buf in &updates {
    let u = Update::decode_v1(buf.as_ref()).map_err(|e| to_napi_err("decode_v1", e))?;
    txn
      .apply_update(u)
      .map_err(|e| to_napi_err("apply_update", e))?;
  }
  let merged = txn.encode_state_as_update_v1(&StateVector::default());
  Ok(Buffer::from(merged))
}

#[napi]
pub fn encode_state_vector_from_update_v1(update: Buffer) -> Result<Buffer> {
  let sv = yrs::encode_state_vector_from_update_v1(update.as_ref())
    .map_err(|e| to_napi_err("encode_state_vector_from_update_v1", e))?;
  Ok(Buffer::from(sv))
}

#[napi]
pub fn diff_update_v1(update: Buffer, state_vector: Buffer) -> Result<Buffer> {
  let diff = yrs::diff_updates_v1(update.as_ref(), state_vector.as_ref())
    .map_err(|e| to_napi_err("diff_updates_v1", e))?;
  Ok(Buffer::from(diff))
}

#[napi]
pub fn compact_snapshot_v1(updates: Vec<Buffer>) -> Result<CompactedSnapshotV1> {
  let doc = Doc::with_options(Options {
    skip_gc: false,
    ..Options::default()
  });
  let mut txn = doc.transact_mut();
  for buf in &updates {
    let u = Update::decode_v1(buf.as_ref()).map_err(|e| to_napi_err("decode_v1", e))?;
    txn
      .apply_update(u)
      .map_err(|e| to_napi_err("apply_update", e))?;
  }
  let state = txn.encode_state_as_update_v1(&StateVector::default());
  let state_vector = txn.state_vector().encode_v1();
  Ok(CompactedSnapshotV1 {
    state: Buffer::from(state),
    state_vector: Buffer::from(state_vector),
  })
}

#[napi]
pub fn compact_snapshot_v2(updates: Vec<Buffer>) -> Result<CompactedSnapshotV2> {
  compact_snapshot_v2_mixed(None, updates)
}

#[napi]
pub fn compact_snapshot_v2_mixed(
  base_v2: Option<Buffer>,
  updates_v1: Vec<Buffer>,
) -> Result<CompactedSnapshotV2> {
  let doc = Doc::with_options(Options {
    skip_gc: false,
    ..Options::default()
  });
  let mut txn = doc.transact_mut();
  if let Some(ref base) = base_v2 {
    if !base.as_ref().is_empty() {
      let decoded = Update::decode_v2(base.as_ref()).map_err(|e| to_napi_err("decode_v2", e))?;
      txn
        .apply_update(decoded)
        .map_err(|e| to_napi_err("apply_update_v2", e))?;
    }
  }
  for buf in &updates_v1 {
    let u = Update::decode_v1(buf.as_ref()).map_err(|e| to_napi_err("decode_v1", e))?;
    txn
      .apply_update(u)
      .map_err(|e| to_napi_err("apply_update", e))?;
  }
  let state_v2 = txn.encode_state_as_update_v2(&StateVector::default());
  let state_vector = txn.state_vector().encode_v1();
  Ok(CompactedSnapshotV2 {
    state_v2: Buffer::from(state_v2),
    state_vector: Buffer::from(state_vector),
  })
}

#[napi]
pub fn project_yjs_update_to_markdown(update: Buffer) -> Result<Option<String>> {
  let bytes = update.as_ref();
  if bytes.is_empty() {
    return Ok(None);
  }
  let doc = Doc::new();
  {
    let mut txn = doc.transact_mut();
    let decoded = Update::decode_v1(bytes).map_err(|e| to_napi_err("decode_v1", e))?;
    txn
      .apply_update(decoded)
      .map_err(|e| to_napi_err("apply_update", e))?;
  }
  Ok(markdown::project_doc_to_markdown(&doc))
}

#[napi]
pub fn project_yjs_update_v2_to_markdown(update_v2: Buffer) -> Result<Option<String>> {
  let bytes = update_v2.as_ref();
  if bytes.is_empty() {
    return Ok(None);
  }
  let doc = Doc::new();
  {
    let mut txn = doc.transact_mut();
    let decoded = Update::decode_v2(bytes).map_err(|e| to_napi_err("decode_v2", e))?;
    txn
      .apply_update(decoded)
      .map_err(|e| to_napi_err("apply_update", e))?;
  }
  Ok(markdown::project_doc_to_markdown(&doc))
}

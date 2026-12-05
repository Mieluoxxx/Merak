use yrs::types::text::Diff;
use yrs::types::Attrs;
use yrs::{
  Any, Doc, GetString, Number, Out, ReadTxn, Text, Transact, Xml, XmlElementRef, XmlFragment,
  XmlOut, XmlTextRef,
};

const BLOCKNOTE_FRAGMENT_NAME: &str = "document-store";
const DEFAULT_EMBED_HEIGHT: i64 = 460;
const MIN_EMBED_HEIGHT: i64 = 160;
const MAX_EMBED_HEIGHT: i64 = 1200;

fn any_to_string(val: &Any) -> String {
  match val {
    Any::String(s) => s.to_string(),
    Any::Bool(b) => b.to_string(),
    Any::Number(Number::Int(i)) => i.to_string(),
    Any::Number(Number::Float(n)) => {
      if n.fract() == 0.0 && n.is_finite() {
        format!("{}", *n as i64)
      } else {
        n.to_string()
      }
    }
    _ => String::new(),
  }
}

fn any_to_f64(val: &Any) -> Option<f64> {
  match val {
    Any::Number(Number::Int(i)) => Some(*i as f64),
    Any::Number(Number::Float(n)) if n.is_finite() => Some(*n),
    Any::String(s) => s.trim().parse::<f64>().ok().filter(|n| n.is_finite()),
    _ => None,
  }
}

fn any_is_truthy(val: &Any) -> bool {
  match val {
    Any::Bool(b) => *b,
    Any::String(s) => !s.is_empty(),
    Any::Number(Number::Int(i)) => *i != 0,
    Any::Number(Number::Float(n)) => *n != 0.0 && !n.is_nan(),
    Any::Null | Any::Undefined => false,
    _ => true,
  }
}

fn read_string_attr<T: ReadTxn>(el: &XmlElementRef, txn: &T, key: &str) -> String {
  el.get_attribute(txn, key)
    .map(|out| match out {
      Out::Any(a) => any_to_string(&a),
      _ => String::new(),
    })
    .unwrap_or_default()
}

fn read_f64_attr<T: ReadTxn>(el: &XmlElementRef, txn: &T, key: &str) -> Option<f64> {
  el.get_attribute(txn, key).and_then(|out| match out {
    Out::Any(a) => any_to_f64(&a),
    _ => None,
  })
}

fn read_bool_attr<T: ReadTxn>(el: &XmlElementRef, txn: &T, key: &str) -> bool {
  el.get_attribute(txn, key)
    .map(|out| match out {
      Out::Any(Any::Bool(b)) => b,
      Out::Any(Any::String(s)) => s.as_ref() == "true",
      _ => false,
    })
    .unwrap_or(false)
}

fn escape_attr_value(value: &str) -> String {
  let mut out = String::with_capacity(value.len());
  let mut chars = value.chars().peekable();
  while let Some(c) = chars.next() {
    match c {
      '\\' => out.push_str("\\\\"),
      '"' => out.push_str("\\\""),
      '\r' => {
        if chars.peek() == Some(&'\n') {
          chars.next();
        }
        out.push(' ');
      }
      '\n' => out.push(' '),
      _ => out.push(c),
    }
  }
  out.trim().to_string()
}

fn clamp_embed_height(val: Option<f64>) -> i64 {
  match val {
    Some(n) if n.is_finite() => (n.round() as i64).clamp(MIN_EMBED_HEIGHT, MAX_EMBED_HEIGHT),
    _ => DEFAULT_EMBED_HEIGHT,
  }
}

fn clamp_image_width(val: Option<f64>) -> Option<i64> {
  match val {
    Some(n) if n.is_finite() && n > 0.0 => Some((n.round() as i64).clamp(48, 2400)),
    _ => None,
  }
}

fn clamp_column_width(val: Option<f64>) -> f64 {
  match val {
    Some(n) if n.is_finite() && n > 0.0 => {
      let clamped = n.clamp(0.1, 10.0);
      (clamped * 1000.0).round() / 1000.0
    }
    _ => 1.0,
  }
}

fn format_js_number(n: f64) -> String {
  if (n - n.round()).abs() < 1e-9 {
    format!("{}", n.round() as i64)
  } else {
    format!("{n}")
  }
}

fn wrap_inline_code(text: &str) -> String {
  let mut max_ticks = 0usize;
  let mut current = 0usize;
  for b in text.bytes() {
    if b == b'`' {
      current += 1;
      if current > max_ticks {
        max_ticks = current;
      }
    } else {
      current = 0;
    }
  }
  let fence = "`".repeat(max_ticks + 1);
  let needs_space = text.starts_with('`') || text.ends_with('`');
  if needs_space {
    format!("{fence} {text} {fence}")
  } else {
    format!("{fence}{text}{fence}")
  }
}

fn format_link_destination(href: &str) -> String {
  if href
    .chars()
    .any(|c| c.is_whitespace() || matches!(c, '(' | ')' | '<' | '>'))
  {
    let mut escaped = String::with_capacity(href.len() + 2);
    escaped.push('<');
    for c in href.chars() {
      match c {
        '<' => escaped.push_str("%3C"),
        '>' => escaped.push_str("%3E"),
        c if c.is_whitespace() => escaped.push_str("%20"),
        _ => escaped.push(c),
      }
    }
    escaped.push('>');
    escaped
  } else {
    href.to_string()
  }
}

fn apply_inline_marks(text: &str, attrs: Option<&Attrs>) -> String {
  if text.is_empty() {
    return String::new();
  }
  let Some(attrs) = attrs else {
    return text.to_string();
  };

  let trimmed_start = text.trim_start();
  let leading_len = text.len() - trimmed_start.len();
  let leading = &text[..leading_len];
  let core = trimmed_start.trim_end();
  if core.is_empty() {
    return text.to_string();
  }
  let trailing_start = leading_len + core.len();
  let trailing = &text[trailing_start..];

  let has_truthy = |key: &str| attrs.get(key).map(any_is_truthy).unwrap_or(false);

  let mut formatted = if has_truthy("code") {
    wrap_inline_code(core)
  } else {
    let mut s = core.to_string();
    if has_truthy("bold") {
      s = format!("**{s}**");
    }
    if has_truthy("italic") {
      s = format!("*{s}*");
    }
    if has_truthy("strike") {
      s = format!("~~{s}~~");
    }
    s
  };

  let href = attrs.get("link").and_then(|v| match v {
    Any::String(s) if !s.is_empty() => Some(s.to_string()),
    Any::Map(m) => m.get("href").and_then(|h| match h {
      Any::String(s) if !s.is_empty() => Some(s.to_string()),
      _ => None,
    }),
    _ => None,
  });

  if let Some(href) = href {
    formatted = format!("[{formatted}]({})", format_link_destination(&href));
  }

  let mut out = String::with_capacity(leading.len() + formatted.len() + trailing.len());
  out.push_str(leading);
  out.push_str(&formatted);
  out.push_str(trailing);
  out
}

fn serialize_xml_text<T: ReadTxn>(xml_text: &XmlTextRef, txn: &T) -> String {
  let diffs: Vec<Diff<()>> = xml_text.diff(txn, |_| ());
  let mut out = String::new();
  for diff in diffs {
    match diff.insert {
      Out::Any(Any::String(s)) => {
        out.push_str(&apply_inline_marks(s.as_ref(), diff.attributes.as_deref()));
      }
      Out::YXmlElement(el) => {
        let tag = el.tag().to_ascii_lowercase();
        if tag == "merakequation" {
          let latex = read_string_attr(&el, txn, "latex");
          let trimmed = latex.trim();
          if !trimmed.is_empty() {
            out.push('$');
            out.push_str(trimmed);
            out.push('$');
          }
        } else if tag == "hardbreak" {
          out.push('\n');
        } else {
          out.push_str(&serialize_inline_children(&el, txn));
        }
      }
      _ => {}
    }
  }
  out
}

fn serialize_inline_children<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> String {
  let mut out = String::new();
  for child in el.children(txn) {
    match child {
      XmlOut::Text(t) => out.push_str(&serialize_xml_text(&t, txn)),
      XmlOut::Element(sub) => {
        let tag = sub.tag().to_ascii_lowercase();
        if tag == "merakequation" {
          let latex = read_string_attr(&sub, txn, "latex");
          let trimmed = latex.trim();
          if !trimmed.is_empty() {
            out.push('$');
            out.push_str(trimmed);
            out.push('$');
          }
        } else if tag == "hardbreak" {
          out.push('\n');
        } else {
          out.push_str(&serialize_inline_children(&sub, txn));
        }
      }
      _ => {}
    }
  }
  out
}

fn serialize_plain_text<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> String {
  let mut out = String::new();
  for child in el.children(txn) {
    match child {
      XmlOut::Text(t) => out.push_str(&t.get_string(txn)),
      XmlOut::Element(sub) => {
        if sub.tag().eq_ignore_ascii_case("hardbreak") {
          out.push('\n');
        } else {
          out.push_str(&serialize_plain_text(&sub, txn));
        }
      }
      _ => {}
    }
  }
  out
}

fn serialize_code_block<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> String {
  let language = read_string_attr(el, txn, "language");
  let language = language.trim();
  let code = serialize_plain_text(el, txn);
  let mut max_fence = 2usize;
  let mut current = 0usize;
  for b in code.bytes() {
    if b == b'`' {
      current += 1;
      if current > max_fence {
        max_fence = current;
      }
    } else {
      current = 0;
    }
  }
  let fence = "`".repeat((max_fence + 1).max(3));
  format!("{fence}{language}\n{code}\n{fence}")
}

fn collect_table_rows<T: ReadTxn>(el: &XmlElementRef, txn: &T, rows: &mut Vec<XmlElementRef>) {
  for child in el.children(txn) {
    if let XmlOut::Element(sub) = child {
      if sub.tag().eq_ignore_ascii_case("tablerow") {
        rows.push(sub);
      } else {
        collect_table_rows(&sub, txn, rows);
      }
    }
  }
}

fn serialize_table<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> String {
  let mut row_els = Vec::new();
  collect_table_rows(el, txn, &mut row_els);
  if row_els.is_empty() {
    return String::new();
  }

  let mut matrix: Vec<Vec<String>> = Vec::with_capacity(row_els.len());
  let mut max_cols = 0usize;

  for row_el in &row_els {
    let mut cells = Vec::new();
    for child in row_el.children(txn) {
      let XmlOut::Element(cell_el) = child else {
        continue;
      };
      let cell_tag = cell_el.tag().to_ascii_lowercase();
      if cell_tag != "tablecell" && cell_tag != "tableheader" {
        continue;
      }
      let mut parts = Vec::new();
      for inner in cell_el.children(txn) {
        match inner {
          XmlOut::Text(t) => parts.push(serialize_xml_text(&t, txn)),
          XmlOut::Element(e) => parts.push(serialize_inline_children(&e, txn)),
          _ => {}
        }
      }
      let joined = parts.join(" ");
      let escaped = joined
        .replace("\r\n", "<br>")
        .replace('\n', "<br>")
        .replace('|', "\\|");
      cells.push(escaped.trim().to_string());
    }
    if cells.len() > max_cols {
      max_cols = cells.len();
    }
    matrix.push(cells);
  }

  if max_cols == 0 {
    return String::new();
  }

  let pad_row = |cells: &[String]| -> String {
    let mut padded: Vec<&str> = cells.iter().map(|s| s.as_str()).collect();
    while padded.len() < max_cols {
      padded.push("");
    }
    format!("| {} |", padded.join(" | "))
  };

  let mut lines = Vec::with_capacity(matrix.len() + 1);
  lines.push(pad_row(&matrix[0]));
  lines.push(format!("| {} |", vec!["---"; max_cols].join(" | ")));
  for row in matrix.iter().skip(1) {
    lines.push(pad_row(row));
  }
  lines.join("\n")
}

fn serialize_column_list<T: ReadTxn>(el: &XmlElementRef, txn: &T) -> String {
  let mut cols: Vec<(f64, String)> = Vec::new();
  for child in el.children(txn) {
    let XmlOut::Element(col) = child else {
      continue;
    };
    if !col.tag().eq_ignore_ascii_case("column") {
      continue;
    }
    let width = clamp_column_width(read_f64_attr(&col, txn, "width"));
    let col_children: Vec<XmlOut> = col.children(txn).collect();
    let md = serialize_container_sequence(&col_children, txn, 0);
    cols.push((width, md));
  }
  if cols.is_empty() {
    return String::new();
  }

  let mut lines = vec![":::columns".to_string()];
  for (width, md) in cols {
    if (width - 1.0).abs() <= 0.001 {
      lines.push("::col".to_string());
    } else {
      lines.push(format!("::col{{width=\"{}\"}}", format_js_number(width)));
    }
    let trimmed = md.trim();
    if !trimmed.is_empty() {
      lines.push(trimmed.to_string());
    }
  }
  lines.push(":::".to_string());
  lines.join("\n")
}

fn format_image_markdown(url: &str, caption: &str, width: Option<i64>, alignment: &str) -> String {
  let mut esc_cap = String::with_capacity(caption.len());
  let mut chars = caption.chars().peekable();
  while let Some(c) = chars.next() {
    match c {
      '\\' => esc_cap.push_str("\\\\"),
      ']' => esc_cap.push_str("\\]"),
      '\r' => {
        if chars.peek() == Some(&'\n') {
          chars.next();
        }
        esc_cap.push(' ');
      }
      '\n' => esc_cap.push(' '),
      _ => esc_cap.push(c),
    }
  }
  let mut attrs = Vec::new();
  if let Some(w) = width {
    attrs.push(format!("width={w}"));
  }
  if alignment == "center" || alignment == "right" {
    attrs.push(format!("align={alignment}"));
  }
  if attrs.is_empty() {
    format!("![{esc_cap}]({url})")
  } else {
    format!("![{esc_cap}]({url}){{{}}}", attrs.join(" "))
  }
}

struct SerializedBlock {
  text: String,
  is_list_item: bool,
}

fn serialize_block_container<T: ReadTxn>(
  container: &XmlElementRef,
  txn: &T,
  depth: usize,
  list_index: usize,
) -> Option<SerializedBlock> {
  let mut content_el: Option<XmlElementRef> = None;
  let mut nested_groups: Vec<XmlElementRef> = Vec::new();

  for child in container.children(txn) {
    let XmlOut::Element(el) = child else {
      continue;
    };
    if el.tag().eq_ignore_ascii_case("blockgroup") {
      nested_groups.push(el);
    } else if content_el.is_none() {
      content_el = Some(el);
    }
  }

  let content_el = content_el?;
  let indent = "  ".repeat(depth);
  let tag = content_el.tag().to_ascii_lowercase();
  let mut main_text = String::new();
  let mut is_list_item = false;

  match tag.as_str() {
    "paragraph" => {
      main_text = serialize_inline_children(&content_el, txn);
    }
    "heading" => {
      let raw_level = read_f64_attr(&content_el, txn, "level").unwrap_or(1.0);
      let level = (raw_level.round() as usize).clamp(1, 6);
      let inline = serialize_inline_children(&content_el, txn);
      let hashes = "#".repeat(level);
      main_text = if inline.is_empty() {
        format!("{hashes} ")
      } else {
        format!("{hashes} {inline}")
      };
    }
    "bulletlistitem" | "togglelistitem" => {
      is_list_item = true;
      main_text = format!("{indent}- {}", serialize_inline_children(&content_el, txn));
    }
    "numberedlistitem" => {
      is_list_item = true;
      main_text = format!(
        "{indent}{list_index}. {}",
        serialize_inline_children(&content_el, txn)
      );
    }
    "checklistitem" => {
      is_list_item = true;
      let checked = read_bool_attr(&content_el, txn, "checked");
      let mark = if checked { "x" } else { " " };
      main_text = format!(
        "{indent}- [{mark}] {}",
        serialize_inline_children(&content_el, txn)
      );
    }
    "quote" => {
      let inline = serialize_inline_children(&content_el, txn);
      main_text = inline
        .split('\n')
        .map(|line| format!("> {line}"))
        .collect::<Vec<_>>()
        .join("\n");
    }
    "codeblock" => {
      main_text = serialize_code_block(&content_el, txn);
    }
    "divider" => {
      main_text = "---".to_string();
    }
    "image" => {
      let url = read_string_attr(&content_el, txn, "url");
      if !url.is_empty() && !url.starts_with("blob:") {
        let caption = read_string_attr(&content_el, txn, "caption");
        let width = clamp_image_width(read_f64_attr(&content_el, txn, "previewWidth"));
        let align = read_string_attr(&content_el, txn, "textAlignment");
        main_text = format_image_markdown(&url, &caption, width, &align);
      }
    }
    "table" => {
      main_text = serialize_table(&content_el, txn);
    }
    "file" | "audio" | "video" => {
      let url = read_string_attr(&content_el, txn, "url");
      if !url.is_empty() {
        let caption = read_string_attr(&content_el, txn, "caption");
        let name = read_string_attr(&content_el, txn, "name");
        let label = if !caption.is_empty() {
          caption
        } else if !name.is_empty() {
          name
        } else {
          url.clone()
        };
        main_text = format!("[{label}]({})", format_link_destination(&url));
      }
    }
    "merakchild" => {
      let node_id = read_string_attr(&content_el, txn, "nodeId");
      if !node_id.is_empty() {
        let raw_type = read_string_attr(&content_el, txn, "nodeType");
        let node_type = match raw_type.as_str() {
          "doc" | "excalidraw" | "html" | "canvas" | "folder" => raw_type.as_str(),
          _ => "doc",
        };
        let raw_title = read_string_attr(&content_el, txn, "title");
        let title = if raw_title.is_empty() {
          "Untitled"
        } else {
          raw_title.as_str()
        };
        main_text = format!(
          "::child{{node=\"{}\" type=\"{node_type}\" title=\"{}\"}}",
          escape_attr_value(&node_id),
          escape_attr_value(title)
        );
      }
    }
    "merakembed" => {
      let node_id = read_string_attr(&content_el, txn, "nodeId");
      if !node_id.is_empty() {
        let height = clamp_embed_height(read_f64_attr(&content_el, txn, "height"));
        main_text = format!(
          "::embed{{node=\"{}\" height=\"{height}\"}}",
          escape_attr_value(&node_id)
        );
      }
    }
    "merakblockequation" => {
      let latex = read_string_attr(&content_el, txn, "latex");
      let trimmed = latex.trim();
      if !trimmed.is_empty() {
        main_text = format!("$$\n{trimmed}\n$$");
      }
    }
    "columnlist" => {
      main_text = serialize_column_list(&content_el, txn);
    }
    _ => {
      main_text = serialize_inline_children(&content_el, txn);
    }
  }

  let mut nested_parts = Vec::new();
  for group in &nested_groups {
    let group_children: Vec<XmlOut> = group.children(txn).collect();
    let rendered = serialize_container_sequence(
      &group_children,
      txn,
      if is_list_item { depth + 1 } else { depth },
    );
    if !rendered.is_empty() {
      nested_parts.push(rendered);
    }
  }

  if nested_parts.is_empty() {
    return Some(SerializedBlock {
      text: main_text,
      is_list_item,
    });
  }

  let joiner = if is_list_item { "\n" } else { "\n\n" };
  let combined = if main_text.is_empty() {
    nested_parts.join("\n\n")
  } else {
    let mut parts = Vec::with_capacity(nested_parts.len() + 1);
    parts.push(main_text);
    parts.extend(nested_parts);
    parts.join(joiner)
  };

  Some(SerializedBlock {
    text: combined,
    is_list_item,
  })
}

fn serialize_container_sequence<T: ReadTxn>(
  children: &[XmlOut],
  txn: &T,
  depth: usize,
) -> String {
  let mut rendered: Vec<SerializedBlock> = Vec::new();
  let mut numbered_counter: usize = 0;

  for child in children {
    let XmlOut::Element(el) = child else {
      continue;
    };
    let tag = el.tag().to_ascii_lowercase();

    if tag == "blockgroup" {
      numbered_counter = 0;
      let inner_children: Vec<XmlOut> = el.children(txn).collect();
      let inner = serialize_container_sequence(&inner_children, txn, depth);
      if !inner.is_empty() {
        rendered.push(SerializedBlock {
          text: inner,
          is_list_item: false,
        });
      }
      continue;
    }

    if tag == "columnlist" {
      numbered_counter = 0;
      let cols_md = serialize_column_list(el, txn);
      if !cols_md.is_empty() {
        rendered.push(SerializedBlock {
          text: cols_md,
          is_list_item: false,
        });
      }
      continue;
    }

    if tag == "blockcontainer" {
      let first_el = el.children(txn).find_map(|c| match c {
        XmlOut::Element(e) => Some(e),
        _ => None,
      });
      if let Some(first) = first_el {
        if first.tag().eq_ignore_ascii_case("numberedlistitem") {
          let start_attr = read_f64_attr(&first, txn, "start");
          if numbered_counter == 0 {
            if let Some(s) = start_attr {
              if s >= 1.0 {
                numbered_counter = s.round() as usize;
              } else {
                numbered_counter = 1;
              }
            } else {
              numbered_counter = 1;
            }
          } else {
            numbered_counter += 1;
          }
        } else {
          numbered_counter = 0;
        }
      } else {
        numbered_counter = 0;
      }

      if let Some(block) =
        serialize_block_container(el, txn, depth, if numbered_counter == 0 { 1 } else { numbered_counter })
      {
        rendered.push(block);
      }
    }
  }

  let non_empty: Vec<SerializedBlock> = rendered
    .into_iter()
    .filter(|b| !b.text.trim().is_empty())
    .collect();
  if non_empty.is_empty() {
    return String::new();
  }

  let mut output = non_empty[0].text.clone();
  for i in 1..non_empty.len() {
    let sep = if non_empty[i - 1].is_list_item && non_empty[i].is_list_item {
      "\n"
    } else {
      "\n\n"
    };
    output.push_str(sep);
    output.push_str(&non_empty[i].text);
  }
  output
}

pub fn project_doc_to_markdown(doc: &Doc) -> Option<String> {
  let fragment = doc.get_or_insert_xml_fragment(BLOCKNOTE_FRAGMENT_NAME);
  let txn = doc.transact();
  if fragment.len(&txn) == 0 {
    return None;
  }
  let root_children: Vec<XmlOut> = fragment.children(&txn).collect();
  let markdown = serialize_container_sequence(&root_children, &txn, 0);
  if markdown.contains("](blob:") {
    return None;
  }
  Some(markdown)
}

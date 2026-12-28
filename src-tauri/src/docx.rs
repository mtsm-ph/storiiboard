//! A Word document's text for script import (Kevin, Dec 12): its paragraphs, in order, and nothing else. The file can
//! come from anyone, so this is a trust boundary and the reader is strict: whatever it isn't sure of, it refuses with a
//! line saying why (each line has its `error.*` entry in src/core/i18n/locales).
//!
//! Only `word/document.xml` is read, in memory, from the file's own bytes: nothing is unpacked to disk, nothing is
//! fetched, no entity is expanded, and nothing is logged (no path, no text, no name). The zip is walked by hand, every
//! length checked before it is used; the one part is inflated with flate2 and its XML read with quick-xml in one linear
//! loop over an allow-list of WordprocessingML elements (docs/SBD_FORMAT.md, the kept script's `docx`).

use std::path::Path;

use flate2::{Crc, Decompress, FlushDecompress, Status};
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, PrefixDeclaration, ResolveResult};
use quick_xml::NsReader;
use tauri::{AppHandle, Manager, Runtime};

use crate::pictures::{read_within, Offered};

pub(crate) const PASSWORD: &str =
    "That Word document has a password. Save a copy without one and import the copy.";
pub(crate) const OLD_DOC: &str =
    "That is an older Word document (.doc). Save it as .docx and import that.";
pub(crate) const NOT_WORD: &str =
    "That isn't a Word document Storiiboard can read. Save it again as .docx and import that.";
pub(crate) const ZIP64: &str =
    "That Word document is packed as ZIP64, which Storiiboard doesn't read. Save it again as .docx and import that.";
pub(crate) const COMPRESSION: &str = "That Word document is compressed in a way Storiiboard doesn't read. Save it again as .docx and import that.";
pub(crate) const TWICE: &str = "That Word document holds its text twice, so Storiiboard can't tell which is right. Save it again as .docx and import that.";
pub(crate) const SIZES: &str = "That Word document is damaged: its text doesn't match the size or checksum it gives. Save it again as .docx and import that.";
pub(crate) const DAMAGED: &str =
    "That Word document is damaged, so Storiiboard can't read it. Save it again as .docx and import that.";
pub(crate) const MANY_FILES: &str = "That Word document holds more than 5,000 files, the most Storiiboard reads. Save it again as .docx and import that.";
pub(crate) const TOO_LARGE: &str = "That Word document is over 50 MB, the most Storiiboard reads. Save a copy without its pictures and import that.";
pub(crate) const TEXT_TOO_LARGE: &str = "The text in that Word document is too large for Storiiboard to read. Copy it into a new document and import that.";
pub(crate) const XML: &str = "That Word document's text holds something Word never writes, so Storiiboard doesn't read it. Save it again as .docx and import that.";

/// The largest .docx read: a script's text is far smaller; the rest is pictures, and those are never read.
pub(crate) const MAX_DOCX_BYTES: u64 = 50 * 1024 * 1024;
/// The largest `word/document.xml` unpacked, by the size the directory gives, before one byte is inflated.
pub(crate) const MAX_XML_BYTES: u64 = 20 * 1024 * 1024;
/// The most text handed to the page: its UTF-8 bytes plus one per paragraph.
pub(crate) const MAX_TEXT_BYTES: usize = 10 * 1024 * 1024;
/// The most entries in the zip's directory: a long document with many pictures has a few hundred.
const MAX_ENTRIES: u16 = 5_000;
/// The most paragraphs read. 20 MB of XML can hold millions of empty paragraphs, whose cost is the list's and not the
/// text's, so the text's cap alone doesn't bound it; a feature's script has well under 20,000.
const MAX_PARAGRAPHS: usize = 200_000;
/// The deepest the XML may nest; Word's own documents stay far below.
const MAX_DEPTH: usize = 256;
/// The most namespace declarations in scope at once: Word declares a few dozen, on the root. Set here, never the crate's
/// default, so a change there can't loosen it.
const MAX_NAMESPACES: usize = 128;

const OLE: &[u8] = &[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const END_RECORD: &[u8] = b"PK\x05\x06";
const ZIP64_LOCATOR: &[u8] = b"PK\x06\x07";
const ZIP64_END_RECORD: &[u8] = b"PK\x06\x06";
const CENTRAL: &[u8] = b"PK\x01\x02";
const LOCAL: &[u8] = b"PK\x03\x04";
const WANTED: &str = "word/document.xml";
/// Flag bits that say an entry is encrypted: 0 (encrypted), 6 (strong encryption), 13 (the directory is encrypted).
const ENCRYPTED: u16 = 1 | 1 << 6 | 1 << 13;
/// Flag bit 3: the CRC and sizes follow the data, so the local header may hold zeros for them.
const DESCRIPTOR: u16 = 1 << 3;

const W_TRANSITIONAL: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W_STRICT: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";

/// A Word document's paragraphs, from its bytes: pure, no file, no app.
pub(crate) fn paragraphs(bytes: &[u8]) -> Result<Vec<String>, String> {
    let xml = document_xml(bytes).map_err(str::to_owned)?;
    read_xml(&xml).map_err(str::to_owned)
}

/// A picked .docx's paragraphs (script import): read only when the person offered it, within MAX_DOCX_BYTES, so a file
/// that grows while it is read is refused too.
#[tauri::command]
pub async fn script_docx_read<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = read_within(
            &app.state::<Offered>(),
            Path::new(&path),
            MAX_DOCX_BYTES,
            TOO_LARGE,
        )?;
        paragraphs(&bytes)
    })
    .await
    .map_err(|error| error.to_string())?
}

type Refusal = &'static str;

fn le16(bytes: &[u8], at: usize) -> Result<u16, Refusal> {
    let b = bytes
        .get(at..at.checked_add(2).ok_or(DAMAGED)?)
        .ok_or(DAMAGED)?;
    Ok(u16::from_le_bytes([b[0], b[1]]))
}

fn le32(bytes: &[u8], at: usize) -> Result<u32, Refusal> {
    let b = bytes
        .get(at..at.checked_add(4).ok_or(DAMAGED)?)
        .ok_or(DAMAGED)?;
    Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

/// One entry of the zip's directory, as the directory gives it.
struct Entry {
    flags: u16,
    method: u16,
    crc: u32,
    packed: u32,
    size: u32,
    name: std::ops::Range<usize>,
    extra: std::ops::Range<usize>,
    offset: u32,
}

/// The bytes of `word/document.xml`, by the zip's rules, strictly.
fn document_xml(bytes: &[u8]) -> Result<Vec<u8>, Refusal> {
    // 1. An OLE file: an encrypted .docx is one (its package inside, as EncryptedPackage), and so is an old .doc.
    if bytes.starts_with(OLE) {
        let marker: Vec<u8> = "EncryptedPackage"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let encrypted = bytes.windows(marker.len()).any(|w| w == marker.as_slice());
        return Err(if encrypted { PASSWORD } else { OLD_DOC });
    }
    // 2. The end record: from the end back, the one whose comment reaches exactly the file's end.
    let len = bytes.len();
    if len < 22 {
        return Err(NOT_WORD);
    }
    let lowest = len.saturating_sub(22 + 0xFFFF);
    let mut records = (lowest..=len - 22).rev().filter(|&at| {
        &bytes[at..at + 4] == END_RECORD
            && le16(bytes, at + 20).is_ok_and(|comment| at + 22 + comment as usize == len)
    });
    let end = records.next().ok_or(NOT_WORD)?;
    // Another record whose comment reaches the end too, or a record (or ZIP64's) hidden in this one's comment, is what
    // some other zip readers take: one file would read two ways.
    if records.next().is_some()
        || bytes[end + 22..]
            .windows(4)
            .any(|w| w == END_RECORD || w == ZIP64_END_RECORD || w == ZIP64_LOCATOR)
    {
        return Err(DAMAGED);
    }
    let disk = le16(bytes, end + 4)?;
    let directory_disk = le16(bytes, end + 6)?;
    let here = le16(bytes, end + 8)?;
    let count = le16(bytes, end + 10)?;
    let directory_size = le32(bytes, end + 12)?;
    let directory_offset = le32(bytes, end + 16)?;
    // 3. ZIP64, in any of the places it shows.
    if (end >= 20 && &bytes[end - 20..end - 16] == ZIP64_LOCATOR)
        || here == 0xFFFF
        || count == 0xFFFF
        || directory_size == 0xFFFF_FFFF
        || directory_offset == 0xFFFF_FFFF
    {
        return Err(ZIP64);
    }
    // 4. One disk, and a directory that ends exactly where the end record starts.
    if disk != 0 || directory_disk != 0 || here != count {
        return Err(DAMAGED);
    }
    if count > MAX_ENTRIES {
        return Err(MANY_FILES);
    }
    let start = directory_offset as usize;
    if start.checked_add(directory_size as usize) != Some(end) {
        return Err(DAMAGED);
    }
    // 5. The directory, exactly `count` headers, ending exactly at its end.
    let mut at = start;
    let mut wanted: Option<Entry> = None;
    for _ in 0..count {
        let header = bytes
            .get(at..at + 46)
            .filter(|_| at + 46 <= end)
            .ok_or(DAMAGED)?;
        if &header[..4] != CENTRAL {
            return Err(DAMAGED);
        }
        let name_len = le16(bytes, at + 28)? as usize;
        let extra_len = le16(bytes, at + 30)? as usize;
        let comment_len = le16(bytes, at + 32)? as usize;
        let name = at + 46..at + 46 + name_len;
        let extra = name.end..name.end + extra_len;
        let next = extra.end + comment_len;
        if next > end {
            return Err(DAMAGED);
        }
        // 6. The one entry wanted, its name compared as ASCII without case.
        if bytes[name.clone()].eq_ignore_ascii_case(WANTED.as_bytes()) {
            if wanted.is_some() {
                return Err(TWICE);
            }
            wanted = Some(Entry {
                flags: le16(bytes, at + 8)?,
                method: le16(bytes, at + 10)?,
                crc: le32(bytes, at + 16)?,
                packed: le32(bytes, at + 20)?,
                size: le32(bytes, at + 24)?,
                name,
                extra,
                offset: le32(bytes, at + 42)?,
            });
        }
        at = next;
    }
    if at != end {
        return Err(DAMAGED);
    }
    let entry = wanted.ok_or(NOT_WORD)?;
    if entry.packed == 0xFFFF_FFFF
        || entry.size == 0xFFFF_FFFF
        || entry.offset == 0xFFFF_FFFF
        || has_zip64_extra(&bytes[entry.extra.clone()])?
    {
        return Err(ZIP64);
    }
    // 7. Encryption, then the method, then the size, before one byte is inflated.
    if entry.flags & ENCRYPTED != 0 || entry.method == 99 {
        return Err(PASSWORD);
    }
    if entry.method != 0 && entry.method != 8 {
        return Err(COMPRESSION);
    }
    if u64::from(entry.size) > MAX_XML_BYTES {
        return Err(TEXT_TOO_LARGE);
    }
    // 8. Its local header: before the directory, the same name, method and encryption bits, and the same CRC and
    // sizes (or zeros, only when bit 3 says they follow the data).
    let local = entry.offset as usize;
    let local_end = local.checked_add(30).ok_or(SIZES)?;
    if local_end > start || &bytes[local..local + 4] != LOCAL {
        return Err(SIZES);
    }
    let local_flags = le16(bytes, local + 6)?;
    let local_method = le16(bytes, local + 8)?;
    let local_crc = le32(bytes, local + 14)?;
    let local_packed = le32(bytes, local + 18)?;
    let local_size = le32(bytes, local + 22)?;
    let local_name_len = le16(bytes, local + 26)? as usize;
    let local_extra_len = le16(bytes, local + 28)? as usize;
    let local_extra = local_end + local_name_len..local_end + local_name_len + local_extra_len;
    let data_start = local_extra.end;
    if data_start > start {
        return Err(SIZES);
    }
    // ZIP64 in the local header alone still means sizes this reader doesn't take, once its lengths are inside the file.
    if local_packed == 0xFFFF_FFFF
        || local_size == 0xFFFF_FFFF
        || has_zip64_extra(&bytes[local_extra])?
    {
        return Err(ZIP64);
    }
    let data_end = data_start.checked_add(entry.packed as usize).ok_or(SIZES)?;
    let later = local_flags & DESCRIPTOR != 0;
    let agrees = |local: u32, directory: u32| local == directory || (later && local == 0);
    if data_end > start
        || bytes[local_end..local_end + local_name_len] != bytes[entry.name.clone()]
        || local_method != entry.method
        || local_flags & ENCRYPTED != entry.flags & ENCRYPTED
        || !agrees(local_crc, entry.crc)
        || !agrees(local_packed, entry.packed)
        || !agrees(local_size, entry.size)
    {
        return Err(SIZES);
    }
    // 9. Unpack, then the CRC. The data descriptor after the data isn't read: the data itself has just proved the
    // directory's numbers, which is all a descriptor could say.
    let packed = &bytes[data_start..data_end];
    let xml = if entry.method == 0 {
        if entry.packed != entry.size {
            return Err(SIZES);
        }
        packed.to_vec()
    } else {
        inflate(packed, entry.size as usize)?
    };
    let mut crc = Crc::new();
    crc.update(&xml);
    if crc.sum() != entry.crc {
        return Err(SIZES);
    }
    Ok(xml)
}

/// Whether an entry's extra fields hold a ZIP64 one (0x0001). Fields that don't fit their space are damage.
fn has_zip64_extra(extra: &[u8]) -> Result<bool, Refusal> {
    let mut at = 0;
    while at < extra.len() {
        let id = le16(extra, at)?;
        let size = le16(extra, at + 2)? as usize;
        if id == 0x0001 {
            return Ok(true);
        }
        at += 4 + size;
        if at > extra.len() {
            return Err(DAMAGED);
        }
    }
    Ok(false)
}

/// A raw deflate stream that must end by itself, give exactly `size` bytes and use exactly all of `packed`. At most
/// `size + 1` bytes are ever written, whatever the stream holds. Every way it can go wrong is one answer, so nothing
/// leans on how one backend fails (on the Mac another crate turns on zlib-rs for the same flate2).
fn inflate(packed: &[u8], size: usize) -> Result<Vec<u8>, Refusal> {
    let mut out = vec![0u8; size + 1];
    let mut stream = Decompress::new(false);
    loop {
        let read = stream.total_in() as usize;
        let written = stream.total_out() as usize;
        let input = packed.get(read..).ok_or(SIZES)?;
        let output = out.get_mut(written..).ok_or(SIZES)?;
        let status = stream
            .decompress(input, output, FlushDecompress::Finish)
            .map_err(|_| SIZES)?;
        let (now_read, now_written) = (stream.total_in() as usize, stream.total_out() as usize);
        if status == Status::StreamEnd {
            break;
        }
        if now_written > size || (now_read == read && now_written == written) {
            return Err(SIZES);
        }
    }
    if stream.total_out() as usize != size || stream.total_in() as usize != packed.len() {
        return Err(SIZES);
    }
    out.truncate(size);
    Ok(out)
}

/// What an open element is, so its children are read for what they can hold.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Open {
    /// Skipped with everything in it.
    Skip,
    /// The root, `document`.
    Document,
    /// Holds paragraphs: the body, or a table, row, cell, content control, custom XML or tracked insertion around them.
    Block { body: bool, cell: bool },
    /// A paragraph being read.
    Paragraph,
    /// Holds runs inside a paragraph: a hyperlink, a content control, a field, a ruby's base…
    Inline,
    /// A ruby: only its base is read, never its reading (`rt`).
    Ruby,
    /// A tracked deletion (`del`, `moveFrom`) inside a paragraph: only its field marks are read, since Word keeps a
    /// field's own marks where they stand while a deletion is pending, and the field must still close.
    Deleted,
    /// A run inside a deletion: only its `fldChar`.
    DeletedRun,
    /// A run.
    Run,
    /// A run's own properties.
    RunProperties,
    /// A paragraph's properties.
    ParagraphProperties,
    /// The properties of a paragraph's mark (`pPr/rPr`).
    MarkProperties,
    /// A `t`: its text kept, or left out as a field's code.
    Text { keep: bool },
}

/// A run's text, held until the run ends, so it doesn't matter where its `rPr` stands.
#[derive(Default)]
struct Run {
    text: String,
    vanish: bool,
    caps: bool,
}

/// The paragraphs as they are read.
struct Reading {
    namespace: &'static str,
    paragraphs: Vec<String>,
    /// The bytes of the paragraphs finished, plus one each.
    finished: usize,
    /// The paragraph being read, and any before it whose mark was deleted: one growing buffer.
    paragraph: String,
    /// `paragraph` holds paragraphs whose mark was deleted, waiting to run on into the next.
    joining: bool,
    mark_deleted: bool,
    in_paragraph: bool,
    runs: Vec<Run>,
    /// Complex fields open: whether each has passed its separate.
    fields: Vec<bool>,
    /// How many open fields are still before their separate (their code).
    in_code: usize,
    body_seen: bool,
}

impl Reading {
    fn new(namespace: &'static str) -> Self {
        Self {
            namespace,
            paragraphs: Vec::new(),
            finished: 0,
            paragraph: String::new(),
            joining: false,
            mark_deleted: false,
            in_paragraph: false,
            runs: Vec::new(),
            fields: Vec::new(),
            in_code: 0,
            body_seen: false,
        }
    }

    fn check_size(&self) -> Result<(), Refusal> {
        let held: usize = self.runs.iter().map(|run| run.text.len()).sum();
        if self.finished + self.paragraph.len() + held > MAX_TEXT_BYTES {
            return Err(TEXT_TOO_LARGE);
        }
        Ok(())
    }

    /// Text into the innermost run, or the paragraph when no run is open.
    fn push_text(&mut self, text: &str) -> Result<(), Refusal> {
        match self.runs.last_mut() {
            Some(run) => run.text.push_str(text),
            None => self.paragraph.push_str(text),
        }
        self.check_size()
    }

    fn push_char(&mut self, c: char) -> Result<(), Refusal> {
        if self.in_code == 0 {
            let mut buffer = [0u8; 4];
            self.push_text(c.encode_utf8(&mut buffer))?;
        }
        Ok(())
    }

    fn end_run(&mut self) -> Result<(), Refusal> {
        let Some(run) = self.runs.pop() else {
            return Ok(());
        };
        if run.vanish {
            return Ok(());
        }
        if run.caps {
            self.push_text(&run.text.to_uppercase())
        } else {
            self.push_text(&run.text)
        }
    }

    fn end_paragraph(&mut self) -> Result<(), Refusal> {
        self.in_paragraph = false;
        if self.mark_deleted {
            self.joining = true;
            Ok(())
        } else {
            self.flush()
        }
    }

    fn flush(&mut self) -> Result<(), Refusal> {
        self.joining = false;
        if self.paragraphs.len() >= MAX_PARAGRAPHS {
            return Err(TEXT_TOO_LARGE);
        }
        let paragraph = std::mem::take(&mut self.paragraph);
        self.finished += paragraph.len() + 1;
        self.paragraphs.push(paragraph);
        self.check_size()
    }

    /// A join never crosses a table cell's edge or the body's end.
    fn end_join(&mut self) -> Result<(), Refusal> {
        if self.joining {
            self.flush()?;
        }
        Ok(())
    }

    /// A complex field's begin, separate or end. A separate or end with no begin is ignored.
    fn field(&mut self, kind: Option<&str>) {
        match kind {
            Some("begin") => {
                self.fields.push(false);
                self.in_code += 1;
            }
            Some("separate") => {
                let first = self.fields.last_mut().filter(|separated| !**separated);
                if let Some(separated) = first {
                    *separated = true;
                    self.in_code -= 1;
                }
            }
            Some("end") => {
                let in_code = self.fields.pop() == Some(false);
                self.in_code -= usize::from(in_code);
            }
            _ => {}
        }
    }

    fn close(&mut self, open: Open) -> Result<(), Refusal> {
        match open {
            Open::Paragraph => self.end_paragraph(),
            Open::Run => self.end_run(),
            Open::Block { body, cell } => {
                if cell || body {
                    self.end_join()?;
                }
                if body && !self.fields.is_empty() {
                    return Err(XML);
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
}

/// A character XML 1.0 allows (its `Char`): Rust's `char` already leaves out the surrogates.
fn xml_char(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r' | '\u{20}'..='\u{D7FF}' | '\u{E000}'..='\u{FFFD}' | '\u{10000}'..)
}

/// A reference's character: one of the five predefined names, or a character reference to a character XML allows.
fn reference(name: &str) -> Result<char, Refusal> {
    Ok(match name {
        "lt" => '<',
        "gt" => '>',
        "amp" => '&',
        "apos" => '\'',
        "quot" => '"',
        _ => {
            let number = name.strip_prefix('#').ok_or(XML)?;
            let (digits, radix) = match number.strip_prefix('x') {
                Some(hex) => (hex, 16),
                None => (number, 10),
            };
            // Digits only: from_str_radix alone would take a sign.
            if digits.is_empty() || !digits.chars().all(|d| d.is_digit(radix)) {
                return Err(XML);
            }
            let c = u32::from_str_radix(digits, radix)
                .ok()
                .and_then(char::from_u32)
                .ok_or(XML)?;
            if !xml_char(c) {
                return Err(XML);
            }
            c
        }
    })
}

/// Raw text (an attribute's value, or the whole of the tag's attributes) with every reference checked and decoded.
fn decode(raw: &str) -> Result<String, Refusal> {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let semicolon = after.find(';').ok_or(XML)?;
        out.push(reference(&after[..semicolon])?);
        rest = &after[semicolon + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

/// A tag's attributes, read strictly, on every tag (the root's and skipped ones included) before anything else is asked
/// of it. quick-xml's namespace scope reads the same attributes for `xmlns` itself, but stops without a word at the
/// first attribute it can't read and takes a namespace's value raw: so a namespace declared after a broken attribute
/// would be missed, and a tag no XML parser accepts could still change which namespace an element is in.
fn check_attributes(element: &BytesStart) -> Result<(), Refusal> {
    let raw = element.attributes_raw();
    // The syntax quick-xml's iterator lets by: a `<` anywhere, and a value's closing quote run into the next name.
    let mut quote = None;
    let mut closed = false;
    for b in raw.bytes() {
        if b == b'<' || (closed && !matches!(b, b' ' | b'\t' | b'\r' | b'\n')) {
            return Err(XML);
        }
        closed = false;
        match quote {
            Some(q) if b == q => {
                quote = None;
                closed = true;
            }
            None if b == b'"' || b == b'\'' => quote = Some(b),
            _ => {}
        }
    }
    decode(raw)?;
    // With quick-xml's own checks on: a name without a value, an unquoted value, a name twice.
    for attribute in element.attributes() {
        let attribute = attribute.map_err(|_| XML)?;
        let Some(declaration) = attribute.key.as_namespace_binding() else {
            continue;
        };
        // Taken raw by the scope, so a reference in it would be bound unread.
        if attribute.value.contains('&') {
            return Err(XML);
        }
        // `xmlns:` with no prefix, and a prefix taken away (`xmlns:x=""`, which XML 1.0's namespaces don't allow).
        if let PrefixDeclaration::Named(prefix) = declaration {
            if prefix.is_empty() || attribute.value.is_empty() {
                return Err(XML);
            }
        }
    }
    Ok(())
}

/// In text kept, a line end reads as a space.
fn spaced(text: &str) -> String {
    text.replace(['\r', '\n'], " ")
}

/// An attribute in the root's namespace (through its own prefix), decoded; two of the same name are refused.
fn word_attribute(
    reader: &NsReader<&[u8]>,
    element: &BytesStart,
    namespace: &str,
    name: &str,
) -> Result<Option<String>, Refusal> {
    let mut found = None;
    for attribute in element.attributes() {
        let attribute = attribute.map_err(|_| XML)?;
        let (bound, local) = reader.resolver().resolve_attribute(attribute.key);
        if bound == ResolveResult::Bound(Namespace(namespace)) && local.as_ref() == name {
            if found.is_some() {
                return Err(XML);
            }
            found = Some(decode(&attribute.value)?);
        }
    }
    Ok(found)
}

/// On: no `val`, or one other than `0`, `false`, `off`.
fn is_on(val: Option<String>) -> bool {
    !matches!(val.as_deref(), Some("0" | "false" | "off"))
}

/// The paragraphs of `word/document.xml`: one loop, linear, a stack of what each open element is.
fn read_xml(bytes: &[u8]) -> Result<Vec<String>, Refusal> {
    let text = std::str::from_utf8(bytes).map_err(|_| XML)?;
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    if !text.chars().all(xml_char) {
        return Err(XML);
    }
    let mut reader = NsReader::from_str(text);
    reader
        .resolver_mut()
        .set_max_namespace_bindings(MAX_NAMESPACES);
    let mut stack: Vec<Open> = Vec::new();
    let mut reading: Option<Reading> = None;
    let mut first = true;
    loop {
        let event = reader.read_event().map_err(|_| XML)?;
        let was_first = std::mem::replace(&mut first, false);
        match event {
            Event::Decl(declaration) => {
                if !was_first {
                    return Err(XML);
                }
                if let Some(encoding) = declaration.encoding() {
                    let encoding = encoding.map_err(|_| XML)?;
                    if !encoding.eq_ignore_ascii_case("utf-8")
                        && !encoding.eq_ignore_ascii_case("us-ascii")
                    {
                        return Err(XML);
                    }
                }
            }
            Event::DocType(_) => return Err(XML),
            Event::PI(_) | Event::Comment(_) => {}
            // The root: one element, `document` in one of Word's two namespaces, by namespace and never by prefix.
            Event::Start(ref element) | Event::Empty(ref element) if stack.is_empty() => {
                check_attributes(element)?;
                if reading.is_some() {
                    return Err(XML);
                }
                let (bound, local) = reader.resolver().resolve_element(element.name());
                let namespace = match bound {
                    ResolveResult::Bound(Namespace(W_TRANSITIONAL)) => W_TRANSITIONAL,
                    ResolveResult::Bound(Namespace(W_STRICT)) => W_STRICT,
                    _ => return Err(NOT_WORD),
                };
                if local.as_ref() != "document" {
                    return Err(NOT_WORD);
                }
                reading = Some(Reading::new(namespace));
                if matches!(event, Event::Start(_)) {
                    stack.push(Open::Document);
                }
            }
            Event::Start(ref element) | Event::Empty(ref element) => {
                check_attributes(element)?;
                let empty = matches!(event, Event::Empty(_));
                if stack.len() >= MAX_DEPTH {
                    return Err(XML);
                }
                let Some(reading) = reading.as_mut() else {
                    return Err(XML);
                };
                let parent = *stack.last().ok_or(XML)?;
                let (bound, local) = reader.resolver().resolve_element(element.name());
                let ours = bound == ResolveResult::Bound(Namespace(reading.namespace));
                let name = if ours && parent != Open::Skip {
                    local.as_ref()
                } else {
                    ""
                };
                let open = match (parent, name) {
                    (Open::Skip, _) | (_, "") => Open::Skip,
                    (Open::Document, "body") => {
                        if reading.body_seen {
                            return Err(XML);
                        }
                        reading.body_seen = true;
                        Open::Block {
                            body: true,
                            cell: false,
                        }
                    }
                    (Open::Document, _) => Open::Skip,
                    (Open::Block { .. }, "p") => {
                        reading.in_paragraph = true;
                        reading.mark_deleted = false;
                        Open::Paragraph
                    }
                    (Open::Block { .. }, "tc") => {
                        reading.end_join()?;
                        Open::Block {
                            body: false,
                            cell: true,
                        }
                    }
                    (
                        Open::Block { .. },
                        "tbl" | "tr" | "sdt" | "sdtContent" | "customXml" | "ins" | "moveTo",
                    ) => Open::Block {
                        body: false,
                        cell: false,
                    },
                    (Open::Block { .. }, _) => Open::Skip,
                    (_, "p") if reading.in_paragraph => return Err(XML),
                    (Open::Paragraph, "pPr") => Open::ParagraphProperties,
                    (Open::Paragraph | Open::Inline, "r") => {
                        reading.runs.push(Run::default());
                        Open::Run
                    }
                    (Open::Paragraph | Open::Inline, "ruby") => Open::Ruby,
                    (
                        Open::Paragraph | Open::Inline,
                        "hyperlink" | "smartTag" | "customXml" | "sdt" | "sdtContent" | "fldSimple"
                        | "ins" | "moveTo" | "bdo" | "dir" | "rubyBase",
                    ) => Open::Inline,
                    (Open::Ruby, "rubyBase") => Open::Inline,
                    (Open::Paragraph | Open::Inline, "del" | "moveFrom") => Open::Deleted,
                    (Open::Deleted, "r") => Open::DeletedRun,
                    (
                        Open::Deleted,
                        "hyperlink" | "smartTag" | "customXml" | "sdt" | "sdtContent" | "fldSimple"
                        | "ins" | "moveTo" | "bdo" | "dir" | "del" | "moveFrom",
                    ) => Open::Deleted,
                    (Open::Run, "rPr") => Open::RunProperties,
                    (Open::Run, "t") => Open::Text {
                        keep: reading.in_code == 0,
                    },
                    (Open::Run, "tab" | "ptab") => {
                        reading.push_char('\t')?;
                        Open::Skip
                    }
                    (Open::Run, "br" | "cr") => {
                        reading.push_char('\n')?;
                        Open::Skip
                    }
                    (Open::Run, "noBreakHyphen") => {
                        reading.push_char('-')?;
                        Open::Skip
                    }
                    // In a deleted run too: nothing else in one is read.
                    (Open::Run | Open::DeletedRun, "fldChar") => {
                        let kind =
                            word_attribute(&reader, element, reading.namespace, "fldCharType")?;
                        reading.field(kind.as_deref());
                        Open::Skip
                    }
                    // A ruby sits inside a run and holds runs; one inside a ruby's own run isn't read.
                    (Open::Run, "ruby") if reading.runs.len() == 1 => Open::Ruby,
                    (Open::RunProperties, "vanish" | "caps") => {
                        let on = is_on(word_attribute(&reader, element, reading.namespace, "val")?);
                        if let Some(run) = reading.runs.last_mut() {
                            if name == "vanish" {
                                run.vanish = on;
                            } else {
                                run.caps = on;
                            }
                        }
                        Open::Skip
                    }
                    (Open::ParagraphProperties, "rPr") => Open::MarkProperties,
                    (Open::MarkProperties, "del" | "moveFrom") => {
                        reading.mark_deleted = true;
                        Open::Skip
                    }
                    _ => Open::Skip,
                };
                if empty {
                    reading.close(open)?;
                } else {
                    stack.push(open);
                }
            }
            Event::End(_) => {
                let open = stack.pop().ok_or(XML)?;
                reading.as_mut().ok_or(XML)?.close(open)?;
            }
            Event::Text(content) => {
                if stack.is_empty() {
                    if !content
                        .chars()
                        .all(|c| matches!(c, ' ' | '\t' | '\r' | '\n'))
                    {
                        return Err(XML);
                    }
                } else if let (Some(Open::Text { keep: true }), Some(reading)) =
                    (stack.last(), reading.as_mut())
                {
                    reading.push_text(&spaced(&content.xml10_content()))?;
                }
            }
            Event::CData(content) => {
                if stack.is_empty() {
                    return Err(XML);
                }
                if let (Some(Open::Text { keep: true }), Some(reading)) =
                    (stack.last(), reading.as_mut())
                {
                    reading.push_text(&spaced(&content.xml10_content()))?;
                }
            }
            Event::GeneralRef(name) => {
                let c = reference(&name)?;
                if stack.is_empty() {
                    return Err(XML);
                }
                if let (Some(Open::Text { keep: true }), Some(reading)) =
                    (stack.last(), reading.as_mut())
                {
                    let c = if c == '\r' || c == '\n' { ' ' } else { c };
                    let mut buffer = [0u8; 4];
                    reading.push_text(c.encode_utf8(&mut buffer))?;
                }
            }
            Event::Eof => break,
        }
    }
    if !stack.is_empty() {
        return Err(XML);
    }
    let reading = reading.ok_or(NOT_WORD)?;
    if !reading.body_seen {
        return Err(NOT_WORD);
    }
    Ok(reading.paragraphs)
}

#[cfg(test)]
pub(crate) use tests::sample_docx;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::time::{Duration, Instant};

    use flate2::write::DeflateEncoder;
    use flate2::Compression;

    const ALL: &[&str] = &[
        PASSWORD,
        OLD_DOC,
        NOT_WORD,
        ZIP64,
        COMPRESSION,
        TWICE,
        SIZES,
        DAMAGED,
        MANY_FILES,
        TOO_LARGE,
        TEXT_TOO_LARGE,
        XML,
    ];

    fn deflate(data: &[u8]) -> Vec<u8> {
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(data).unwrap();
        encoder.finish().unwrap()
    }

    fn crc32(data: &[u8]) -> u32 {
        let mut crc = Crc::new();
        crc.update(data);
        crc.sum()
    }

    /// One part of a test zip, every field of it free to lie: the directory's values, and the local header's apart
    /// from them (None: the same as the directory's).
    #[derive(Clone)]
    struct Part {
        name: Vec<u8>,
        data: Vec<u8>,
        flags: u16,
        method: u16,
        crc: u32,
        packed: u32,
        size: u32,
        extra: Vec<u8>,
        local_extra: Vec<u8>,
        offset: Option<u32>,
        local_name: Option<Vec<u8>>,
        local_flags: Option<u16>,
        local_method: Option<u16>,
        local_crc: Option<u32>,
        local_packed: Option<u32>,
        local_size: Option<u32>,
        descriptor: bool,
    }

    impl Part {
        fn with(name: &str, data: Vec<u8>, method: u16, plain: &[u8]) -> Self {
            Self {
                name: name.as_bytes().to_vec(),
                flags: 0,
                method,
                crc: crc32(plain),
                packed: data.len() as u32,
                size: plain.len() as u32,
                data,
                extra: Vec::new(),
                local_extra: Vec::new(),
                offset: None,
                local_name: None,
                local_flags: None,
                local_method: None,
                local_crc: None,
                local_packed: None,
                local_size: None,
                descriptor: false,
            }
        }

        fn deflated(name: &str, plain: &[u8]) -> Self {
            Self::with(name, deflate(plain), 8, plain)
        }

        fn stored(name: &str, plain: &[u8]) -> Self {
            Self::with(name, plain.to_vec(), 0, plain)
        }
    }

    /// A test zip, made here and never saved from any app: its end record free to lie too.
    #[derive(Clone)]
    struct Zip {
        parts: Vec<Part>,
        comment: Vec<u8>,
        disk: u16,
        directory_disk: u16,
        here: Option<u16>,
        count: Option<u16>,
        directory_size: Option<u32>,
        directory_offset: Option<u32>,
        locator: bool,
        /// Bytes between the last part's data and the directory.
        between: Vec<u8>,
    }

    impl Zip {
        fn of(parts: Vec<Part>) -> Self {
            Self {
                parts,
                comment: Vec::new(),
                disk: 0,
                directory_disk: 0,
                here: None,
                count: None,
                directory_size: None,
                directory_offset: None,
                locator: false,
                between: Vec::new(),
            }
        }

        fn bytes(&self) -> Vec<u8> {
            let mut out = Vec::new();
            let mut offsets = Vec::new();
            for part in &self.parts {
                offsets.push(out.len() as u32);
                let name = part.local_name.as_ref().unwrap_or(&part.name);
                out.extend_from_slice(LOCAL);
                out.extend_from_slice(&20u16.to_le_bytes());
                out.extend_from_slice(&part.local_flags.unwrap_or(part.flags).to_le_bytes());
                out.extend_from_slice(&part.local_method.unwrap_or(part.method).to_le_bytes());
                out.extend_from_slice(&[0; 4]);
                out.extend_from_slice(&part.local_crc.unwrap_or(part.crc).to_le_bytes());
                out.extend_from_slice(&part.local_packed.unwrap_or(part.packed).to_le_bytes());
                out.extend_from_slice(&part.local_size.unwrap_or(part.size).to_le_bytes());
                out.extend_from_slice(&(name.len() as u16).to_le_bytes());
                out.extend_from_slice(&(part.local_extra.len() as u16).to_le_bytes());
                out.extend_from_slice(name);
                out.extend_from_slice(&part.local_extra);
                out.extend_from_slice(&part.data);
                if part.descriptor {
                    out.extend_from_slice(b"PK\x07\x08");
                    out.extend_from_slice(&part.crc.to_le_bytes());
                    out.extend_from_slice(&part.packed.to_le_bytes());
                    out.extend_from_slice(&part.size.to_le_bytes());
                }
            }
            out.extend_from_slice(&self.between);
            let start = out.len();
            for (part, offset) in self.parts.iter().zip(offsets) {
                out.extend_from_slice(CENTRAL);
                out.extend_from_slice(&20u16.to_le_bytes());
                out.extend_from_slice(&20u16.to_le_bytes());
                out.extend_from_slice(&part.flags.to_le_bytes());
                out.extend_from_slice(&part.method.to_le_bytes());
                out.extend_from_slice(&[0; 4]);
                out.extend_from_slice(&part.crc.to_le_bytes());
                out.extend_from_slice(&part.packed.to_le_bytes());
                out.extend_from_slice(&part.size.to_le_bytes());
                out.extend_from_slice(&(part.name.len() as u16).to_le_bytes());
                out.extend_from_slice(&(part.extra.len() as u16).to_le_bytes());
                // Comment length, disk, internal and external attributes.
                out.extend_from_slice(&[0; 10]);
                out.extend_from_slice(&part.offset.unwrap_or(offset).to_le_bytes());
                out.extend_from_slice(&part.name);
                out.extend_from_slice(&part.extra);
            }
            let size = (out.len() - start) as u32;
            if self.locator {
                out.extend_from_slice(ZIP64_LOCATOR);
                out.extend_from_slice(&[0; 16]);
            }
            let count = self.parts.len() as u16;
            out.extend_from_slice(END_RECORD);
            out.extend_from_slice(&self.disk.to_le_bytes());
            out.extend_from_slice(&self.directory_disk.to_le_bytes());
            out.extend_from_slice(
                &self
                    .here
                    .unwrap_or(self.count.unwrap_or(count))
                    .to_le_bytes(),
            );
            out.extend_from_slice(&self.count.unwrap_or(count).to_le_bytes());
            out.extend_from_slice(&self.directory_size.unwrap_or(size).to_le_bytes());
            out.extend_from_slice(&self.directory_offset.unwrap_or(start as u32).to_le_bytes());
            out.extend_from_slice(&(self.comment.len() as u16).to_le_bytes());
            out.extend_from_slice(&self.comment);
            out
        }
    }

    const TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#;

    fn xml(body: &str) -> String {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="{W_TRANSITIONAL}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>{body}<w:sectPr/></w:body></w:document>"#
        )
    }

    /// A small document: the parts Word writes around it, then its text.
    fn zip_of(document: &[u8]) -> Zip {
        Zip::of(vec![
            Part::deflated(WANTED, document),
            Part::deflated("[Content_Types].xml", TYPES.as_bytes()),
        ])
    }

    /// A document whose paragraphs are `lines`, stored, for the command's test.
    pub(crate) fn sample_docx(lines: &[&str]) -> Vec<u8> {
        let body: String = lines
            .iter()
            .map(|line| format!("<w:p><w:r><w:t>{line}</w:t></w:r></w:p>"))
            .collect();
        Zip::of(vec![Part::stored(WANTED, xml(&body).as_bytes())]).bytes()
    }

    fn read(body: &str) -> Vec<String> {
        paragraphs(&zip_of(xml(body).as_bytes()).bytes()).unwrap()
    }

    fn refusal(bytes: &[u8]) -> String {
        paragraphs(bytes).expect_err("refused")
    }

    fn refusal_of_xml(document: &str) -> String {
        refusal(&zip_of(document.as_bytes()).bytes())
    }

    fn para(text: &str) -> String {
        format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>")
    }

    // Reads.

    #[test]
    fn reads_a_plain_document_deflated_and_stored() {
        let document = xml(&format!(
            "{}{}",
            para("INT. HARBOR - NIGHT"),
            para("MARA waits.")
        ));
        let want = vec!["INT. HARBOR - NIGHT".to_string(), "MARA waits.".to_string()];
        assert_eq!(
            paragraphs(&zip_of(document.as_bytes()).bytes()),
            Ok(want.clone())
        );
        let stored = Zip::of(vec![
            Part::stored(WANTED, document.as_bytes()),
            Part::stored("[Content_Types].xml", TYPES.as_bytes()),
        ]);
        assert_eq!(paragraphs(&stored.bytes()), Ok(want));
    }

    #[test]
    fn reads_sizes_written_after_the_data() {
        let document = xml(&para("TOM"));
        let mut zip = zip_of(document.as_bytes());
        let part = &mut zip.parts[0];
        part.flags = DESCRIPTOR;
        part.descriptor = true;
        part.local_crc = Some(0);
        part.local_packed = Some(0);
        part.local_size = Some(0);
        assert_eq!(paragraphs(&zip.bytes()), Ok(vec!["TOM".to_string()]));
        // Without bit 3, zeros there are a lie.
        zip.parts[0].flags = 0;
        assert_eq!(refusal(&zip.bytes()), SIZES);
    }

    #[test]
    fn reads_one_with_an_archive_comment() {
        let mut zip = zip_of(xml(&para("MARA")).as_bytes());
        zip.comment = b"Harbor Lights draft, second pass".to_vec();
        assert_eq!(paragraphs(&zip.bytes()), Ok(vec!["MARA".to_string()]));
    }

    #[test]
    fn refuses_an_end_record_hidden_in_the_archive_comment() {
        for sign in [END_RECORD, ZIP64_END_RECORD, ZIP64_LOCATOR] {
            let mut zip = zip_of(xml(&para("MARA")).as_bytes());
            zip.comment = [b"Harbor Lights ".as_slice(), sign, b" draft"].concat();
            assert_eq!(refusal(&zip.bytes()), DAMAGED, "{sign:?}");
        }
        // The file that reads two ways: MARA through its own directory, TOM through a second directory and end record
        // in the comment, as a reader that takes the last end record it finds would read it.
        let tom = Zip::of(vec![Part::stored(WANTED, xml(&para("TOM")).as_bytes())]).bytes();
        let tom_directory = le32(&tom, tom.len() - 6).unwrap() as usize;
        let mut zip = Zip::of(vec![Part::stored(WANTED, xml(&para("MARA")).as_bytes())]);
        zip.between = tom[..tom_directory].to_vec();
        let plain = zip.bytes();
        assert_eq!(paragraphs(&plain), Ok(vec!["MARA".to_string()]));
        let tom_local = le32(&plain, plain.len() - 6).unwrap() as usize - tom_directory;
        let mut hidden = tom[tom_directory..].to_vec();
        hidden[42..46].copy_from_slice(&(tom_local as u32).to_le_bytes());
        let end = hidden.len() - 22;
        hidden[end + 16..end + 20].copy_from_slice(&(plain.len() as u32).to_le_bytes());
        // With a byte after it, its own comment doesn't reach the end and the outer record is the one found first; with
        // none, both reach it and the hidden one is.
        for after in [b"!".as_slice(), b""] {
            zip.comment = [hidden.as_slice(), after].concat();
            assert_eq!(refusal(&zip.bytes()), DAMAGED, "{after:?}");
        }
    }

    #[test]
    fn reads_both_namespaces_by_namespace_never_by_prefix() {
        let documents = [
            format!(
                r#"<w:document xmlns:w="{W_TRANSITIONAL}"><w:body><w:p><w:r><w:t>MARA</w:t></w:r></w:p></w:body></w:document>"#
            ),
            format!(
                r#"<w:document xmlns:w="{W_STRICT}"><w:body><w:p><w:r><w:t>MARA</w:t></w:r></w:p></w:body></w:document>"#
            ),
            format!(
                r#"<document xmlns="{W_TRANSITIONAL}"><body><p><r><t>MARA</t></r></p></body></document>"#
            ),
            format!(
                r#"<x:document xmlns:x="{W_STRICT}"><x:body><x:p><x:r><x:t>MARA</x:t></x:r></x:p></x:body></x:document>"#
            ),
        ];
        for document in documents {
            assert_eq!(
                paragraphs(&zip_of(document.as_bytes()).bytes()),
                Ok(vec!["MARA".to_string()]),
                "{document}"
            );
        }
    }

    #[test]
    fn reads_a_utf8_mark_references_and_a_name_in_another_case() {
        let document = format!(
            "\u{FEFF}{}",
            xml(&para("&lt;&gt;&amp;&apos;&quot; Caf&#233; caf&#xE9;"))
        );
        assert_eq!(
            paragraphs(&zip_of(document.as_bytes()).bytes()),
            Ok(vec!["<>&'\" Café café".to_string()])
        );
        let mut zip = zip_of(xml(&para("TOM")).as_bytes());
        zip.parts[0].name = b"WORD/Document.xml".to_vec();
        assert_eq!(paragraphs(&zip.bytes()), Ok(vec!["TOM".to_string()]));
    }

    // Text rules, each beside its opposite.

    #[test]
    fn text_rules() {
        let cases: &[(&str, &[&str])] = &[
            // A tab in a run is a tab; a tab stop in the paragraph's properties is nothing.
            (
                r#"<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t><w:ptab w:alignment="right"/><w:t>C</w:t></w:r></w:p>"#,
                &["A\tB\tC"],
            ),
            // Every kind of break, and a carriage return, end a line.
            (
                r#"<w:p><w:r><w:t>A</w:t><w:br/><w:t>B</w:t><w:br w:type="page"/><w:t>C</w:t><w:br w:type="column"/><w:t>D</w:t><w:cr/><w:t>E</w:t></w:r></w:p>"#,
                &["A\nB\nC\nD\nE"],
            ),
            // A non-breaking hyphen is one; a soft hyphen is nothing.
            (
                r#"<w:p><w:r><w:t>X</w:t><w:noBreakHyphen/><w:t>RAY</w:t><w:softHyphen/><w:t>S</w:t></w:r></w:p>"#,
                &["X-RAYS"],
            ),
            // Tracked insertions and moved-to text in; deletions and moved-from text out.
            (
                r#"<w:p><w:ins w:id="1"><w:r><w:t>in </w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>out </w:delText></w:r></w:del><w:moveFrom><w:r><w:t>gone </w:t></w:r></w:moveFrom><w:moveTo><w:r><w:t>here</w:t></w:r></w:moveTo></w:p><w:ins><w:p><w:r><w:t>new</w:t></w:r></w:p></w:ins><w:moveTo><w:p><w:r><w:t>moved</w:t></w:r></w:p></w:moveTo><w:moveFrom><w:p><w:r><w:t>left</w:t></w:r></w:p></w:moveFrom>"#,
                &["in here", "new", "moved"],
            ),
            // A deleted paragraph mark runs on into the next paragraph; a moved-from one too.
            (
                r#"<w:p><w:pPr><w:rPr><w:del w:id="3"/></w:rPr></w:pPr><w:r><w:t>MA</w:t></w:r></w:p><w:p><w:pPr><w:rPr><w:moveFrom w:id="4"/></w:rPr></w:pPr><w:r><w:t>R</w:t></w:r></w:p><w:p><w:r><w:t>A</w:t></w:r></w:p>"#,
                &["MARA"],
            ),
            // Only a direct child of pPr/rPr: an insertion mark, a del straight in pPr, or one in an old rPr don't join.
            (
                r#"<w:p><w:pPr><w:rPr><w:ins w:id="5"/></w:rPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:pPr><w:del/></w:pPr><w:r><w:t>B</w:t></w:r></w:p><w:p><w:pPr><w:rPr><w:rPrChange><w:rPr><w:del/></w:rPr></w:rPrChange></w:rPr></w:pPr><w:r><w:t>C</w:t></w:r></w:p><w:p/>"#,
                &["A", "B", "C", ""],
            ),
            // A deleted mark at the end of a cell, or of the body, doesn't join.
            (
                r#"<w:tbl><w:tr><w:tc><w:p><w:pPr><w:rPr><w:del/></w:rPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:pPr><w:rPr><w:del/></w:rPr></w:pPr><w:r><w:t>C</w:t></w:r></w:p>"#,
                &["A", "B", "C"],
            ),
            // Hidden text: vanish on, off by val, and an old value inside rPrChange never counts. Its place in the run
            // doesn't matter.
            (
                r#"<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r><w:r><w:t>late </w:t><w:rPr><w:vanish w:val="true"/></w:rPr></w:r><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>A</w:t></w:r><w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>B</w:t></w:r><w:r><w:rPr><w:vanish w:val="off"/></w:rPr><w:t>C</w:t></w:r><w:r><w:rPr><w:rPrChange><w:rPr><w:vanish/></w:rPr></w:rPrChange></w:rPr><w:t>D</w:t></w:r></w:p>"#,
                &["ABCD"],
            ),
            // Capitals: caps on upper-cases the run; off by val; an old value never counts.
            (
                r#"<w:p><w:r><w:rPr><w:caps/></w:rPr><w:t>mara </w:t></w:r><w:r><w:t>and </w:t><w:rPr><w:caps w:val="1"/></w:rPr></w:r><w:r><w:rPr><w:caps w:val="0"/></w:rPr><w:t>tom </w:t></w:r><w:r><w:rPr><w:rPrChange><w:rPr><w:caps/></w:rPr></w:rPrChange></w:rPr><w:t>rest</w:t></w:r></w:p>"#,
                &["MARA AND tom rest"],
            ),
            // A field's code out, its result in; a field nested in the code is code too.
            (
                r#"<w:p><w:r><w:t>Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText><w:t>code</w:t></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>4</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>IF </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>inner</w:t></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>innerResult</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>shown</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>"#,
                &["Page 4", "shown"],
            ),
            // A field whose result spans paragraphs; a simple field's result.
            (
                r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>TOC</w:t></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Scene 1</w:t></w:r></w:p><w:p><w:r><w:t>Scene 2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p><w:fldSimple w:instr="AUTHOR"><w:r><w:t>TOM</w:t></w:r></w:fldSimple></w:p>"#,
                &["Scene 1", "Scene 2", "TOM"],
            ),
            // A hyperlink, content controls, a smart tag and table cells, in order.
            (
                r#"<w:p><w:hyperlink r:id="x" xmlns:r="urn:r"><w:r><w:t>link</w:t></w:r></w:hyperlink><w:sdt><w:sdtPr><w:alias w:val="no"/></w:sdtPr><w:sdtContent><w:r><w:t> control</w:t></w:r></w:sdtContent></w:sdt><w:smartTag><w:r><w:t> tag</w:t></w:r></w:smartTag></w:p><w:sdt><w:sdtContent><w:p><w:r><w:t>block</w:t></w:r></w:p></w:sdtContent></w:sdt><w:tbl><w:tblPr/><w:tr><w:tc><w:tcPr/><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>3</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
                &["link control tag", "block", "1", "2", "3"],
            ),
            // Drawings, pictures, text boxes and alternate content out, the text in them too.
            (
                r#"<w:p><w:r><w:t>A</w:t><w:drawing><w:txbxContent><w:p><w:r><w:t>box</w:t></w:r></w:p></w:txbxContent></w:drawing><w:pict><w:t>pict</w:t></w:pict><w:object><w:t>obj</w:t></w:object></w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:r><w:t>choice</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>fallback</w:t></w:r></mc:Fallback></mc:AlternateContent><w:r><w:t>B</w:t></w:r></w:p>"#,
                &["AB"],
            ),
            // A ruby's base in, its reading out.
            (
                r#"<w:p><w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>reading</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>base</w:t></w:r></w:rubyBase></w:ruby></w:r></w:p>"#,
                &["base"],
            ),
            // Comments' and notes' marks are nothing.
            (
                r#"<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>A</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r><w:r><w:footnoteReference w:id="1"/><w:endnoteReference w:id="2"/></w:r><w:r><w:t>B</w:t></w:r></w:p>"#,
                &["AB"],
            ),
            // Empty paragraphs are kept, a paragraph with only properties too.
            (r#"<w:p/><w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>"#, &["", ""]),
            // CDATA in a t, and line ends in a t read as spaces, raw or referenced.
            (
                "<w:p><w:r><w:t><![CDATA[a<b]]> one\r\ntwo\nthree&#10;four&#13;five</w:t></w:r></w:p>",
                &["a<b one two three four five"],
            ),
            // An element in another namespace is skipped, whatever prefix it borrows.
            (
                r#"<w:p xmlns:v="urn:decoy"><w:r><w:t>A</w:t><v:t>decoy</v:t></w:r></w:p><w:p xmlns:w="urn:decoy"><w:r><w:t>decoy</w:t></w:r></w:p>"#,
                &["A"],
            ),
            // A field's separate inside a deletion still ends its code: the result is kept.
            (
                r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText><w:t>code</w:t></w:r><w:del w:id="1"><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:del><w:r><w:t>4</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
                &["4"],
            ),
            (
                r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>code</w:t></w:r><w:moveFrom w:id="1"><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:moveFrom><w:r><w:t>4</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
                &["4"],
            ),
            // A field's end inside a deletion still closes it: the next paragraph is read, and the body ends cleanly.
            (
                r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>code</w:t></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Harbor</w:t></w:r><w:del w:id="1"><w:r><w:fldChar w:fldCharType="end"/></w:r></w:del></w:p><w:p><w:r><w:t>Lights</w:t></w:r></w:p>"#,
                &["Harbor", "Lights"],
            ),
            (
                r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>code</w:t></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Harbor</w:t></w:r><w:moveFrom w:id="1"><w:r><w:fldChar w:fldCharType="end"/></w:r></w:moveFrom></w:p><w:p><w:r><w:t>Lights</w:t></w:r></w:p>"#,
                &["Harbor", "Lights"],
            ),
            // A whole field inside one deletion leaves nothing; the text after it stays.
            (
                r#"<w:p><w:del w:id="1"><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:delInstrText>PAGE</w:delInstrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:delText>4</w:delText><w:t>4</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:del><w:r><w:t>after</w:t></w:r></w:p>"#,
                &["after"],
            ),
            // Text, a tab, a break, a hyphen and run properties inside a deletion leave nothing, nested ones too.
            (
                r#"<w:p><w:r><w:t>A</w:t></w:r><w:del w:id="1"><w:r><w:rPr><w:caps/></w:rPr><w:t>x</w:t><w:tab/><w:br/><w:cr/><w:noBreakHyphen/><w:delText>y</w:delText></w:r><w:hyperlink><w:r><w:t>z</w:t><w:tab/></w:r></w:hyperlink><w:ins><w:r><w:t>w</w:t></w:r></w:ins></w:del><w:moveFrom><w:r><w:t>v</w:t><w:br/></w:r></w:moveFrom><w:r><w:t>B</w:t></w:r></w:p>"#,
                &["AB"],
            ),
            // A field mark in a run inside a hyperlink inside a deletion counts.
            (
                r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>code</w:t></w:r><w:del w:id="1"><w:hyperlink><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:hyperlink></w:del><w:r><w:t>shown</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#,
                &["shown"],
            ),
        ];
        for (body, want) in cases {
            let want: Vec<String> = want.iter().map(|s| s.to_string()).collect();
            assert_eq!(read(body), want, "{body}");
        }
    }

    const DELETED_MARK: &str =
        "<w:p><w:pPr><w:rPr><w:del/></w:rPr></w:pPr><w:r><w:t>a</w:t></w:r></w:p>";

    // Its time is `deleted_marks_joining_stays_linear`'s: a bound in seconds couldn't fail for a copy per paragraph.
    #[test]
    fn fifty_thousand_deleted_marks_join_into_one() {
        let read = read(&DELETED_MARK.repeat(50_000));
        assert_eq!(read, vec!["a".repeat(50_000)]);
    }

    #[test]
    fn two_hundred_thousand_paragraphs_at_most() {
        assert_eq!(read(&"<w:p/>".repeat(MAX_PARAGRAPHS)).len(), MAX_PARAGRAPHS);
        let over = "<w:p/>".repeat(MAX_PARAGRAPHS + 1);
        assert_eq!(refusal_of_xml(&xml(&over)), TEXT_TOO_LARGE);
        // The last one a table cell's join, flushed only at the cell's end.
        let cell = format!(
            "{}<w:tbl><w:tr><w:tc><w:p><w:pPr><w:rPr><w:del/></w:rPr></w:pPr><w:r><w:t>a</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
            "<w:p/>".repeat(MAX_PARAGRAPHS)
        );
        assert_eq!(refusal_of_xml(&xml(&cell)), TEXT_TOO_LARGE);
    }

    // Refusals of the zip, in the order the reader checks.

    #[test]
    fn refuses_ole_files() {
        let mut ole = OLE.to_vec();
        ole.extend_from_slice(&[0; 600]);
        assert_eq!(refusal(&ole), OLD_DOC);
        let marker: Vec<u8> = "EncryptedPackage"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        ole.extend_from_slice(&marker);
        ole.extend_from_slice(&[0; 40]);
        assert_eq!(refusal(&ole), PASSWORD);
    }

    #[test]
    fn refuses_a_file_with_no_end_record() {
        assert_eq!(refusal(b""), NOT_WORD);
        assert_eq!(refusal(b"INT. HARBOR - NIGHT\nMARA waits."), NOT_WORD);
        // A comment that doesn't reach exactly the end.
        let mut bytes = zip_of(xml(&para("A")).as_bytes()).bytes();
        bytes.push(0);
        assert_eq!(refusal(&bytes), NOT_WORD);
        let mut zip = zip_of(xml(&para("A")).as_bytes());
        zip.comment = vec![b'x'; 10];
        let mut bytes = zip.bytes();
        bytes.truncate(bytes.len() - 1);
        assert_eq!(refusal(&bytes), NOT_WORD);
    }

    #[test]
    fn refuses_each_sign_of_zip64() {
        let base = zip_of(xml(&para("A")).as_bytes());
        let mut signs: Vec<Zip> = Vec::new();
        let mut zip = base.clone();
        zip.locator = true;
        signs.push(zip);
        let mut zip = base.clone();
        zip.count = Some(0xFFFF);
        signs.push(zip);
        let mut zip = base.clone();
        zip.directory_size = Some(0xFFFF_FFFF);
        signs.push(zip);
        let mut zip = base.clone();
        zip.directory_offset = Some(0xFFFF_FFFF);
        signs.push(zip);
        let mut zip = base.clone();
        zip.parts[0].packed = 0xFFFF_FFFF;
        signs.push(zip);
        let mut zip = base.clone();
        zip.parts[0].size = 0xFFFF_FFFF;
        signs.push(zip);
        let mut zip = base.clone();
        zip.parts[0].offset = Some(0xFFFF_FFFF);
        signs.push(zip);
        let mut zip = base.clone();
        zip.parts[0].extra = vec![0x01, 0x00, 0x08, 0x00, 0, 0, 0, 0, 0, 0, 0, 0];
        signs.push(zip);
        for (i, zip) in signs.iter().enumerate() {
            assert_eq!(refusal(&zip.bytes()), ZIP64, "sign {i}");
        }
        // Another extra field is fine; one that doesn't fit its space is damage.
        let mut zip = base.clone();
        zip.parts[0].extra = vec![0x0A, 0x00, 0x04, 0x00, 1, 2, 3, 4];
        assert_eq!(paragraphs(&zip.bytes()), Ok(vec!["A".to_string()]));
        zip.parts[0].extra = vec![0x0A, 0x00, 0x08, 0x00, 1, 2, 3, 4];
        assert_eq!(refusal(&zip.bytes()), DAMAGED);
    }

    #[test]
    fn refuses_more_than_one_disk_and_a_directory_out_of_place() {
        let base = zip_of(xml(&para("A")).as_bytes());
        let mut zip = base.clone();
        zip.disk = 1;
        assert_eq!(refusal(&zip.bytes()), DAMAGED);
        let mut zip = base.clone();
        zip.directory_disk = 1;
        assert_eq!(refusal(&zip.bytes()), DAMAGED);
        let mut zip = base.clone();
        zip.here = Some(1);
        assert_eq!(refusal(&zip.bytes()), DAMAGED);
        let bytes = base.bytes();
        let start = le32(&bytes, bytes.len() - 6).unwrap();
        let mut zip = base.clone();
        zip.directory_offset = Some(start - 1);
        assert_eq!(refusal(&zip.bytes()), DAMAGED);
        let mut zip = base.clone();
        zip.directory_size = Some(le32(&bytes, bytes.len() - 10).unwrap() + 1);
        assert_eq!(refusal(&zip.bytes()), DAMAGED);
    }

    #[test]
    fn refuses_more_than_five_thousand_entries() {
        let mut parts = vec![Part::stored(WANTED, xml(&para("A")).as_bytes())];
        parts.extend((1..5_000).map(|i| Part::stored(&format!("word/media/image{i}.png"), b"")));
        assert_eq!(
            paragraphs(&Zip::of(parts.clone()).bytes()),
            Ok(vec!["A".to_string()])
        );
        parts.push(Part::stored("word/media/last.png", b""));
        assert_eq!(refusal(&Zip::of(parts).bytes()), MANY_FILES);
        // The count alone decides, before the directory is walked: no header stands behind it.
        let mut zip = zip_of(xml(&para("A")).as_bytes());
        zip.count = Some(5_001);
        assert_eq!(refusal(&zip.bytes()), MANY_FILES);
    }

    #[test]
    fn refuses_a_local_header_at_or_after_the_directory() {
        let base = zip_of(xml(&para("A")).as_bytes());
        let bytes = base.bytes();
        let start = le32(&bytes, bytes.len() - 6).unwrap();
        for offset in [start, start + 10] {
            let mut zip = base.clone();
            zip.parts[0].offset = Some(offset);
            assert_eq!(refusal(&zip.bytes()), SIZES, "offset {offset}");
        }
    }

    #[test]
    fn refuses_zip64_in_the_local_header() {
        let base = zip_of(xml(&para("A")).as_bytes());
        let mut signs: Vec<(&str, Zip)> = Vec::new();
        let mut zip = base.clone();
        zip.parts[0].local_extra = vec![
            0x01, 0x00, 0x10, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        signs.push(("extra field", zip));
        let mut zip = base.clone();
        zip.parts[0].local_packed = Some(0xFFFF_FFFF);
        signs.push(("packed size", zip));
        let mut zip = base.clone();
        zip.parts[0].local_size = Some(0xFFFF_FFFF);
        signs.push(("size", zip));
        for (what, zip) in signs {
            assert_eq!(refusal(&zip.bytes()), ZIP64, "{what}");
        }
        // Another extra field there is fine.
        let mut zip = base.clone();
        zip.parts[0].local_extra = vec![0x0A, 0x00, 0x04, 0x00, 1, 2, 3, 4];
        assert_eq!(paragraphs(&zip.bytes()), Ok(vec!["A".to_string()]));
    }

    #[test]
    fn refuses_a_count_one_off_and_a_broken_header() {
        let base = zip_of(xml(&para("A")).as_bytes());
        for count in [1, 3] {
            let mut zip = base.clone();
            zip.count = Some(count);
            assert_eq!(refusal(&zip.bytes()), DAMAGED, "count {count}");
        }
        let mut bytes = base.bytes();
        let start = le32(&bytes, bytes.len() - 6).unwrap() as usize;
        bytes[start + 3] = 9;
        assert_eq!(refusal(&bytes), DAMAGED);
        // A name running past the directory's end.
        let mut bytes = base.bytes();
        bytes[start + 28] = 0xFF;
        assert_eq!(refusal(&bytes), DAMAGED);
    }

    #[test]
    fn refuses_the_text_twice_or_not_at_all() {
        let document = xml(&para("A"));
        let zip = Zip::of(vec![
            Part::deflated(WANTED, document.as_bytes()),
            Part::deflated("Word/DOCUMENT.xml", document.as_bytes()),
        ]);
        assert_eq!(refusal(&zip.bytes()), TWICE);
        let zip = Zip::of(vec![Part::deflated(
            "word/document2.xml",
            document.as_bytes(),
        )]);
        assert_eq!(refusal(&zip.bytes()), NOT_WORD);
        assert_eq!(refusal(&Zip::of(Vec::new()).bytes()), NOT_WORD);
    }

    #[test]
    fn refuses_encryption_then_compression_then_size() {
        let base = zip_of(xml(&para("A")).as_bytes());
        for flags in [1, 1 << 6, 1 << 13] {
            let mut zip = base.clone();
            zip.parts[0].flags = flags;
            assert_eq!(refusal(&zip.bytes()), PASSWORD, "flags {flags}");
        }
        let mut zip = base.clone();
        zip.parts[0].method = 99;
        assert_eq!(refusal(&zip.bytes()), PASSWORD);
        for method in [9, 12, 14, 93, 1] {
            let mut zip = base.clone();
            zip.parts[0].method = method;
            assert_eq!(refusal(&zip.bytes()), COMPRESSION, "method {method}");
        }
        // Encryption is said first, compression before size.
        let mut zip = base.clone();
        zip.parts[0].flags = 1;
        zip.parts[0].method = 12;
        assert_eq!(refusal(&zip.bytes()), PASSWORD);
        zip.parts[0].flags = 0;
        zip.parts[0].size = MAX_XML_BYTES as u32 + 1;
        assert_eq!(refusal(&zip.bytes()), COMPRESSION);
    }

    #[test]
    fn refuses_a_bomb_declared_small_and_text_declared_over_twenty_mb() {
        let plain = vec![b'a'; MAX_XML_BYTES as usize + 1];
        let packed = deflate(&plain);
        let mut bomb = Part::with(WANTED, packed.clone(), 8, &plain);
        bomb.size = 1_000;
        assert_eq!(refusal(&Zip::of(vec![bomb]).bytes()), SIZES);
        let honest = Part::with(WANTED, packed, 8, &plain);
        let started = Instant::now();
        assert_eq!(refusal(&Zip::of(vec![honest]).bytes()), TEXT_TOO_LARGE);
        // Refused by the size it gives, so nothing is inflated.
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn refuses_sizes_and_checksums_that_lie() {
        let base = zip_of(xml(&para("HARBOR LIGHTS")).as_bytes());
        let size = base.parts[0].size;
        let packed = base.parts[0].packed;
        let mut lies: Vec<(&str, Zip)> = Vec::new();
        for (what, delta) in [("size one less", -1i64), ("size one more", 1)] {
            let mut zip = base.clone();
            zip.parts[0].size = (size as i64 + delta) as u32;
            lies.push((what, zip));
        }
        for (what, delta) in [("packed one less", -1i64), ("packed one more", 1)] {
            let mut zip = base.clone();
            zip.parts[0].packed = (packed as i64 + delta) as u32;
            lies.push((what, zip));
        }
        let mut zip = base.clone();
        zip.parts[0].crc ^= 1;
        lies.push(("crc", zip));
        let mut zip = base.clone();
        zip.parts[0].local_name = Some(b"word/Document.xml".to_vec());
        lies.push(("local name", zip));
        let mut zip = base.clone();
        zip.parts[0].local_method = Some(0);
        lies.push(("local method", zip));
        let mut zip = base.clone();
        zip.parts[0].local_size = Some(size + 1);
        lies.push(("local size", zip));
        let mut zip = base.clone();
        zip.parts[0].local_flags = Some(1);
        lies.push(("local encryption", zip));
        let mut zip = base.clone();
        zip.parts[0].offset = Some(3);
        lies.push(("no local header there", zip));
        // The document last, its data running into the directory.
        let mut zip = Zip::of(vec![base.parts[1].clone(), base.parts[0].clone()]);
        zip.parts[1].packed += 4;
        zip.parts[1].local_packed = Some(packed + 4);
        lies.push(("into the directory", zip));
        // A stored part whose sizes differ.
        let mut zip = Zip::of(vec![Part::stored(WANTED, xml(&para("A")).as_bytes())]);
        zip.parts[0].size -= 1;
        lies.push(("stored sizes", zip));
        // A broken stream.
        let mut zip = base.clone();
        zip.parts[0].data = vec![0xFF; packed as usize];
        lies.push(("broken stream", zip));
        for (what, zip) in lies {
            assert_eq!(refusal(&zip.bytes()), SIZES, "{what}");
        }
        // Bytes between the data and the directory are no lie.
        let mut zip = base.clone();
        zip.between = vec![0; 16];
        assert_eq!(
            paragraphs(&zip.bytes()),
            Ok(vec!["HARBOR LIGHTS".to_string()])
        );
    }

    #[test]
    fn refuses_more_than_ten_mb_of_text_in_twenty_mb_of_xml() {
        let line = format!("{}\n", para(&"a".repeat(1_000)));
        let body = line.repeat(MAX_TEXT_BYTES / 1_000 + 10);
        let document = xml(&body);
        assert!(document.len() as u64 <= MAX_XML_BYTES);
        let zip = Zip::of(vec![Part::stored(WANTED, document.as_bytes())]);
        assert_eq!(refusal(&zip.bytes()), TEXT_TOO_LARGE);
        // Just under is read.
        let body = line.repeat(MAX_TEXT_BYTES / 1_001 - 10);
        let zip = Zip::of(vec![Part::stored(WANTED, xml(&body).as_bytes())]);
        assert!(paragraphs(&zip.bytes()).is_ok());
    }

    // Refusals of the XML.

    #[test]
    fn refuses_what_word_never_writes() {
        let w = W_TRANSITIONAL;
        let cases: Vec<(&str, String)> = vec![
            (
                "nested entities",
                format!(r#"<?xml version="1.0"?><!DOCTYPE w:document [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><w:document xmlns:w="{w}"><w:body><w:p><w:r><w:t>&b;</w:t></w:r></w:p></w:body></w:document>"#),
            ),
            (
                "a system file",
                format!(r#"<!DOCTYPE w:document SYSTEM "file:///C:/Users/robin/notes.txt"><w:document xmlns:w="{w}"><w:body/></w:document>"#),
            ),
            ("an unknown entity", xml(&para("&nbsp;"))),
            ("an unknown entity in an attribute", xml(r#"<w:p><w:r><w:rPr><w:vanish w:val="&bogus;"/></w:rPr></w:r></w:p>"#)),
            ("an entity on an element skipped", xml(r#"<w:p><w:bookmarkStart w:name="&bogus;"/></w:p>"#)),
            ("a dangling ampersand", xml(&para("MARA & TOM"))),
            ("character zero", xml(&para("&#0;"))),
            ("character FFFE", xml(&para("&#xFFFE;"))),
            ("a control character by reference", xml(&para("&#1;"))),
            ("a surrogate by reference", xml(&para("&#xD800;"))),
            ("a signed reference", xml(&para("&#+65;"))),
            ("a raw control character", xml(&para("A\u{1}B"))),
            ("a raw control character skipped", xml("<w:p><w:bookmarkStart w:name=\"\u{7}\"/></w:p>")),
            ("another encoding declared", xml(&para("A")).replace("UTF-8", "UTF-16")),
            ("a declaration later", format!("<!-- x --><?xml version=\"1.0\"?><w:document xmlns:w=\"{w}\"><w:body/></w:document>")),
            ("mismatched tags", xml("<w:p><w:r><w:t>A</w:r></w:t></w:p>")),
            ("unclosed tags", format!(r#"<w:document xmlns:w="{w}"><w:body><w:p>"#)),
            ("text outside the root", format!(r#"<w:document xmlns:w="{w}"><w:body/></w:document>MARA"#)),
            ("text before the root", format!(r#"TOM<w:document xmlns:w="{w}"><w:body/></w:document>"#)),
            ("a second root", format!(r#"<w:document xmlns:w="{w}"><w:body/></w:document><w:document xmlns:w="{w}"><w:body/></w:document>"#)),
            ("a reference outside the root", format!(r#"<w:document xmlns:w="{w}"><w:body/></w:document>&amp;"#)),
            ("a second body", format!(r#"<w:document xmlns:w="{w}"><w:body/><w:body/></w:document>"#)),
            ("a paragraph in a paragraph", xml("<w:p><w:p/></w:p>")),
            ("a paragraph in a hyperlink", xml("<w:p><w:hyperlink><w:p/></w:hyperlink></w:p>")),
            (
                "a field open at the end",
                xml(r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>PAGE</w:t></w:r></w:p>"#),
            ),
            (
                "a field's result open at the end",
                xml(r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:fldChar w:fldCharType="separate"/></w:r></w:p>"#),
            ),
            ("two vals", xml(r#"<w:p><w:r><w:rPr><w:vanish w:val="0" w:val="1"/></w:rPr></w:r></w:p>"#)),
            (
                "two vals through two prefixes",
                xml(&format!(r#"<w:p><w:r><w:rPr><w:vanish xmlns:v="{w}" w:val="0" v:val="1"/></w:rPr></w:r></w:p>"#)),
            ),
        ];
        for (what, document) in cases {
            assert_eq!(refusal_of_xml(&document), XML, "{what}");
        }
        // UTF-16, and bytes that aren't UTF-8.
        let utf16: Vec<u8> = [0xFF, 0xFE]
            .into_iter()
            .chain(xml(&para("A")).encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        assert_eq!(refusal(&zip_of(&utf16).bytes()), XML);
        let utf16_unmarked: Vec<u8> = xml(&para("A"))
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(refusal(&zip_of(&utf16_unmarked).bytes()), XML);
        let mut latin = xml(&para("Caf_")).into_bytes();
        let at = latin.iter().position(|&b| b == b'_').unwrap();
        latin[at] = 0xE9;
        assert_eq!(refusal(&zip_of(&latin).bytes()), XML);
        // US-ASCII declared is fine.
        assert!(paragraphs(
            &zip_of(xml(&para("A")).replace("UTF-8", "us-ascii").as_bytes()).bytes()
        )
        .is_ok());
    }

    #[test]
    fn refuses_attributes_word_never_writes() {
        let w = W_TRANSITIONAL;
        let cases: Vec<(&str, String)> = vec![
            (
                "no value",
                xml(r#"<w:p junk xmlns:w="urn:decoy"><w:r><w:t>A</w:t></w:r></w:p>"#),
            ),
            ("an unquoted value", xml(r#"<w:p w:rsidR=1/>"#)),
            (
                "an empty prefix on the root",
                format!(r#"<document xmlns:="{w}"><body><p><r><t>A</t></r></p></body></document>"#),
            ),
            (
                "a name twice on a paragraph",
                xml(r#"<w:p w:rsidR="1" w:rsidR="2"/>"#),
            ),
            (
                "a name twice on the root",
                format!(r#"<w:document xmlns:w="{w}" xmlns:w="{w}"><w:body/></w:document>"#),
            ),
            (
                "a name twice on a skipped element",
                xml(r#"<w:p><w:bookmarkStart w:id="1" w:id="2"/></w:p>"#),
            ),
            (
                "no space between two attributes",
                xml(r#"<w:p w:rsidR="1"w:rsidP="2"/>"#),
            ),
            (
                "no space after a single-quoted value",
                xml(r#"<w:p w:rsidR='1'w:rsidP='2'/>"#),
            ),
            ("< in a value", xml(r#"<w:p w:rsidR="<"/>"#)),
            (
                "< in a value on a skipped element",
                xml(r#"<w:p><w:bookmarkStart w:name="a<b"/></w:p>"#),
            ),
            (
                "a reference in a namespace on a paragraph",
                xml(
                    r#"<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/m&#97;in"><w:r><w:t>A</w:t></w:r></w:p>"#,
                ),
            ),
            (
                "a reference in a namespace on the root",
                format!(
                    r#"<w:document xmlns:w="{}"><w:body/></w:document>"#,
                    w.replace("main", "m&#97;in")
                ),
            ),
            (
                "a prefix taken away",
                xml(r#"<w:p xmlns:w=""><w:r><w:t>A</w:t></w:r></w:p>"#),
            ),
        ];
        for (what, document) in cases {
            assert_eq!(refusal_of_xml(&document), XML, "{what}");
        }
        // What Word or another honest writer may write still reads.
        let reads: &[(&str, &[&str])] = &[
            (r#"<w:p><w:bookmarkStart xmlns="" w:id="0"/><w:r><w:t>A</w:t></w:r></w:p>"#, &["A"]),
            (r#"<w:p w:rsidR='00A1'><w:r><w:t xml:space='preserve'>A </w:t></w:r></w:p>"#, &["A "]),
            ("<w:p  w:rsidR=\"1\"\t\t w:rsidP=\"2\"\r\n\n w:rsidRDefault=\"3\"  ><w:r><w:t>A</w:t></w:r></w:p>", &["A"]),
            (r#"<w:p><w:bookmarkStart w:name="a>b"/><w:r><w:t>A</w:t></w:r></w:p>"#, &["A"]),
            (r#"<w:p w:rsidR = "1" w:rsidP ='2'><w:r><w:t>A</w:t></w:r></w:p>"#, &["A"]),
        ];
        for (body, want) in reads {
            let want: Vec<String> = want.iter().map(|s| s.to_string()).collect();
            assert_eq!(read(body), want, "{body}");
        }
    }

    #[test]
    fn refuses_another_root_no_body_and_a_decoy_prefix() {
        let cases = [
            r#"<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>"#.to_string(),
            format!(r#"<w:document xmlns:w="{W_TRANSITIONAL}"/>"#),
            format!(r#"<w:document xmlns:w="{W_TRANSITIONAL}"><w:background/></w:document>"#),
            format!(r#"<w:settings xmlns:w="{W_TRANSITIONAL}"><w:body/></w:settings>"#),
            r#"<w:document xmlns:w="urn:decoy"><w:body><w:p/></w:body></w:document>"#.to_string(),
            r#"<w:document><w:body/></w:document>"#.to_string(),
            r#"<?xml version="1.0"?>"#.to_string(),
            String::new(),
        ];
        for document in cases {
            assert_eq!(refusal_of_xml(&document), NOT_WORD, "{document}");
        }
    }

    #[test]
    fn refuses_more_than_256_deep() {
        let deep = |n: usize| {
            // body and p are two; the rest are skipped elements in the paragraph.
            let open = "<w:x>".repeat(n - 3);
            let close = "</w:x>".repeat(n - 3);
            format!(
                r#"<w:document xmlns:w="{W_TRANSITIONAL}"><w:body><w:p>{open}{close}</w:p></w:body></w:document>"#
            )
        };
        assert_eq!(
            paragraphs(&zip_of(deep(MAX_DEPTH).as_bytes()).bytes()),
            Ok(vec![String::new()])
        );
        assert_eq!(refusal_of_xml(&deep(MAX_DEPTH + 1)), XML);
        // An empty element at the deepest level counts as one.
        let empty = format!(
            r#"<w:document xmlns:w="{W_TRANSITIONAL}"><w:body><w:p>{}<w:y/>{}</w:p></w:body></w:document>"#,
            "<w:x>".repeat(MAX_DEPTH - 3),
            "</w:x>".repeat(MAX_DEPTH - 3)
        );
        assert_eq!(refusal_of_xml(&empty), XML);
    }

    #[test]
    fn refuses_more_than_128_namespace_declarations() {
        let declared = |n: usize| {
            let declarations: String = (1..n)
                .map(|i| format!(r#" xmlns:n{i}="urn:n{i}""#))
                .collect();
            format!(
                r#"<w:document xmlns:w="{W_TRANSITIONAL}"{declarations}><w:body><w:p/></w:body></w:document>"#
            )
        };
        assert_eq!(
            paragraphs(&zip_of(declared(MAX_NAMESPACES).as_bytes()).bytes()),
            Ok(vec![String::new()])
        );
        assert_eq!(refusal_of_xml(&declared(MAX_NAMESPACES + 1)), XML);
        // In scope at once: one more on a paragraph counts too.
        let nested = declared(MAX_NAMESPACES).replace("<w:p/>", r#"<w:p xmlns:z="urn:z"/>"#);
        assert_eq!(refusal_of_xml(&nested), XML);
    }

    #[test]
    fn every_prefix_and_every_changed_byte_answers_without_a_panic() {
        let body = format!(
            "{}{}",
            para("INT. HARBOR - NIGHT"),
            r#"<w:p><w:r><w:rPr><w:caps/></w:rPr><w:t>mara</w:t><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#
        );
        let bytes = zip_of(xml(&body).as_bytes()).bytes();
        assert!(paragraphs(&bytes).is_ok());
        for len in 0..bytes.len() {
            let answer = paragraphs(&bytes[..len]);
            let refusal = answer.expect_err("a prefix is refused");
            assert!(ALL.contains(&refusal.as_str()), "{len}: {refusal}");
        }
        for at in 0..bytes.len() {
            for change in [0xFF, 0x01, 0x80] {
                let mut changed = bytes.clone();
                changed[at] ^= change;
                if let Err(refusal) = paragraphs(&changed) {
                    assert!(ALL.contains(&refusal.as_str()), "{at}: {refusal}");
                }
            }
        }
        // The same for the XML on its own, stored, so every byte reaches the reader.
        let document = xml(&body);
        for len in 0..document.len() {
            let zip = Zip::of(vec![Part::stored(WANTED, &document.as_bytes()[..len])]);
            let refusal = paragraphs(&zip.bytes()).expect_err("a cut document is refused");
            assert!(ALL.contains(&refusal.as_str()), "{len}: {refusal}");
        }
        for at in 0..document.len() {
            let mut changed = document.clone().into_bytes();
            changed[at] ^= 0x20;
            let zip = Zip::of(vec![Part::stored(WANTED, &changed)]);
            if let Err(refusal) = paragraphs(&zip.bytes()) {
                assert!(ALL.contains(&refusal.as_str()), "{at}: {refusal}");
            }
        }
    }

    // Time: legal but unkind files stay linear. Each is read at two sizes; eight times the size may take far less than
    // the 64 times a quadratic reader would.

    fn time(document: &str) -> Duration {
        let zip = Zip::of(vec![Part::stored(WANTED, document.as_bytes())]).bytes();
        let started = Instant::now();
        assert!(paragraphs(&zip).is_ok());
        started.elapsed()
    }

    fn stays_linear(make: impl Fn(usize) -> String) {
        let small = time(&make(10_000));
        let large = time(&make(80_000));
        assert!(
            large < small * 24 + Duration::from_millis(500),
            "small {small:?}, large {large:?}"
        );
    }

    #[test]
    fn many_empty_paragraphs_stay_linear() {
        stays_linear(|n| xml(&"<w:p/>".repeat(n)));
    }

    #[test]
    fn one_paragraph_of_many_runs_stays_linear() {
        stays_linear(|n| {
            xml(&format!(
                "<w:p>{}</w:p>",
                "<w:r><w:t>a</w:t></w:r>".repeat(n)
            ))
        });
    }

    #[test]
    fn one_tag_with_many_attributes_stays_linear() {
        stays_linear(|n| {
            let attributes: String = (0..n).map(|i| format!(r#" w:a{i}="1""#)).collect();
            xml(&format!(
                r#"<w:p><w:r><w:rPr><w:vanish w:val="0"{attributes}/></w:rPr><w:t>A</w:t></w:r></w:p>"#
            ))
        });
    }

    #[test]
    fn one_skipped_tag_with_many_attributes_stays_linear() {
        stays_linear(|n| {
            let attributes: String = (0..n).map(|i| format!(r#" w:a{i}="1""#)).collect();
            xml(&format!(
                r#"<w:p><w:bookmarkStart w:id="0"{attributes}/><w:r><w:t>A</w:t></w:r></w:p>"#
            ))
        });
    }

    #[test]
    fn deleted_marks_joining_stays_linear() {
        // Sixteen bytes of text a paragraph, so a copy per paragraph would outweigh the parse (with one, it doesn't).
        let mark = DELETED_MARK.replace(">a<", ">Harbor Lights 1 <");
        stays_linear(|n| xml(&mark.repeat(n)));
    }

    #[test]
    fn many_tags_each_declaring_a_namespace_stay_linear() {
        stays_linear(|n| {
            let tags: String = (0..n)
                .map(|i| format!(r#"<w:p xmlns:n="urn:n{i}"/>"#))
                .collect();
            xml(&tags)
        });
    }
}

//! Whether an `.xml` file Assets keeps may be given back (Kevin, Dec 13 and 18): Save a copy writes one, and a
//! department's copy carries one beside it, only when its bytes aren't a web page or a drawing. A browser treats an
//! `.xml` whose elements are in the XHTML or SVG namespace as a live page and runs its script, so the name alone can't
//! keep "web pages and svg" off. The rule is the page's too (src/features/assets/xmlKind.ts); both are tested against
//! one list of cases (testdata/xml-kind-cases.json), so the two can't drift.
//!
//! The rule: the bytes are read as ASCII (UTF-16 by its mark or its first `<`, each code unit over 0x7F as `?`; a
//! UTF-32, EBCDIC or UTF-7 start can't be read, so it isn't plain). Not plain when the text, without case, holds the
//! XHTML or SVG namespace, an `<?xml-stylesheet` or an `<!ENTITY`; when an `xmlns` attribute's value holds `&` (a
//! character reference can spell a namespace the scan can't see); or when the XML declaration names an encoding other
//! than the five listed. Anything else is plain, text that isn't XML at all included. rtf and eps get no check: the
//! download mark (mark.rs) is their protection.

use std::io::Read;
use std::path::Path;

/// Why such a file isn't written, word for word an `error.*` entry in en.ts (`error.xmlNotPlain`).
pub(crate) const XML_NOT_PLAIN: &str =
    "This XML file is a web page or a drawing that can run script, so no copy is saved.";

/// What the text may not hold, lower case.
const NEEDLES: [&[u8]; 4] = [
    b"www.w3.org/1999/xhtml",
    b"www.w3.org/2000/svg",
    b"<?xml-stylesheet",
    b"<!entity",
];

/// The encodings an XML declaration may name: those the ASCII reading above reads truly.
const ENCODINGS: [&[u8]; 5] = [
    b"utf-8",
    b"utf-16",
    b"us-ascii",
    b"iso-8859-1",
    b"windows-1252",
];

/// How far into the text an XML declaration is looked for.
const DECLARATION_MOST: usize = 1024;

/// Starts the check can't read: UTF-32 by its mark or its first `<`, EBCDIC's `<?xm`, UTF-7's `<`.
const UNREADABLE: [&[u8]; 6] = [
    &[0x00, 0x00, 0xfe, 0xff],
    &[0xff, 0xfe, 0x00, 0x00],
    &[0x00, 0x00, 0x00, b'<'],
    &[b'<', 0x00, 0x00, 0x00],
    &[0x4c, 0x6f, 0xa7, 0x94],
    b"+ADw",
];

/// How the bytes are read, once the first four are in.
enum Reading {
    Start(Vec<u8>),
    Bytes,
    Utf16 { big: bool, odd: Option<u8> },
}

/// Where the scan is in an `xmlns` attribute.
#[derive(Clone, Copy)]
enum Attribute {
    Idle,
    Named,
    Prefix,
    BeforeEquals,
    AfterEquals,
    Value(u8),
}

/// The decoded text's checks, one character at a time, so a file is checked as it streams.
struct Text {
    plain: bool,
    window: Vec<u8>,
    attribute: Attribute,
    head: Vec<u8>,
    head_done: bool,
}

const fn space(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\r' | b'\n')
}

impl Text {
    fn push(&mut self, c: u8) {
        if !self.plain {
            return;
        }
        let c = c.to_ascii_lowercase();
        if !self.head_done {
            self.head.push(c);
            if self.head.len() >= DECLARATION_MOST || self.head.ends_with(b"?>") {
                self.close_head();
            }
        }
        self.attribute = match self.attribute {
            Attribute::Value(quote) if c == quote => Attribute::Idle,
            Attribute::Value(_) if c == b'&' => {
                self.plain = false;
                Attribute::Idle
            }
            Attribute::Value(quote) => Attribute::Value(quote),
            Attribute::Named | Attribute::Prefix if c == b'=' => Attribute::AfterEquals,
            Attribute::Named | Attribute::Prefix | Attribute::BeforeEquals if space(c) => {
                Attribute::BeforeEquals
            }
            Attribute::Named if c == b':' => Attribute::Prefix,
            Attribute::Prefix if c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.') => {
                Attribute::Prefix
            }
            Attribute::BeforeEquals if c == b'=' => Attribute::AfterEquals,
            Attribute::AfterEquals if space(c) => Attribute::AfterEquals,
            Attribute::AfterEquals if c == b'"' || c == b'\'' => Attribute::Value(c),
            _ => Attribute::Idle,
        };
        self.window.push(c);
        if self.window.len() > 64 {
            self.window.drain(..32);
        }
        if NEEDLES.iter().any(|needle| self.window.ends_with(needle)) {
            self.plain = false;
        }
        if !matches!(self.attribute, Attribute::Value(_)) && self.window.ends_with(b"xmlns") {
            self.attribute = Attribute::Named;
        }
    }

    fn close_head(&mut self) {
        if !self.head_done {
            self.head_done = true;
            self.plain &= declaration_plain(&self.head);
        }
    }
}

fn find(text: &[u8], needle: &[u8]) -> Option<usize> {
    text.windows(needle.len()).position(|w| w == needle)
}

/// Whether the XML declaration at the start of `head` (lower case) names no encoding, or one of ENCODINGS.
fn declaration_plain(head: &[u8]) -> bool {
    let Some(rest) = head.strip_prefix(b"<?xml") else {
        return true;
    };
    if !rest.first().copied().is_some_and(space) {
        return true;
    }
    let declaration = &rest[..find(rest, b"?>").unwrap_or(rest.len())];
    let Some(at) = find(declaration, b"encoding") else {
        return true;
    };
    let mut rest = declaration[at + b"encoding".len()..].iter().copied();
    let mut next = rest.find(|c| !space(*c));
    if next != Some(b'=') {
        return false;
    }
    next = rest.find(|c| !space(*c));
    let Some(quote) = next.filter(|q| *q == b'"' || *q == b'\'') else {
        return false;
    };
    let mut value = Vec::new();
    for c in rest {
        if c == quote {
            return ENCODINGS.contains(&value.as_slice());
        }
        value.push(c);
    }
    // No closing quote within the declaration: an encoding the check can't trust.
    false
}

/// The check as the bytes stream: `feed` each piece in order, then `finish`.
pub(crate) struct XmlScan {
    reading: Reading,
    text: Text,
}

impl XmlScan {
    pub(crate) fn new() -> Self {
        Self {
            reading: Reading::Start(Vec::with_capacity(4)),
            text: Text {
                plain: true,
                window: Vec::with_capacity(72),
                attribute: Attribute::Idle,
                head: Vec::new(),
                head_done: false,
            },
        }
    }

    /// Whether everything fed so far can still be plain.
    pub(crate) fn plain(&self) -> bool {
        self.text.plain
    }

    pub(crate) fn feed(&mut self, bytes: &[u8]) {
        if !self.text.plain {
            return;
        }
        let mut bytes = bytes;
        if let Reading::Start(start) = &mut self.reading {
            let take = (4 - start.len()).min(bytes.len());
            start.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
            if start.len() < 4 {
                return;
            }
            self.decide();
        }
        self.decode(bytes);
    }

    /// The verdict, once every byte is fed.
    pub(crate) fn finish(&mut self) -> bool {
        if matches!(self.reading, Reading::Start(_)) {
            self.decide();
        }
        self.text.close_head();
        self.text.plain
    }

    /// How to read the bytes, from the first four (fewer in a shorter file); then reads those four.
    fn decide(&mut self) {
        let Reading::Start(start) = std::mem::replace(&mut self.reading, Reading::Bytes) else {
            return;
        };
        if UNREADABLE.iter().any(|s| start.starts_with(s)) {
            self.text.plain = false;
            return;
        }
        let (reading, skip) = if start.starts_with(&[0xff, 0xfe]) {
            (
                Reading::Utf16 {
                    big: false,
                    odd: None,
                },
                2,
            )
        } else if start.starts_with(&[0xfe, 0xff]) {
            (
                Reading::Utf16 {
                    big: true,
                    odd: None,
                },
                2,
            )
        } else if start.starts_with(&[b'<', 0x00]) {
            (
                Reading::Utf16 {
                    big: false,
                    odd: None,
                },
                0,
            )
        } else if start.starts_with(&[0x00, b'<']) {
            (
                Reading::Utf16 {
                    big: true,
                    odd: None,
                },
                0,
            )
        } else if start.starts_with(&[0xef, 0xbb, 0xbf]) {
            (Reading::Bytes, 3)
        } else {
            (Reading::Bytes, 0)
        };
        self.reading = reading;
        self.decode(&start[skip..]);
    }

    fn decode(&mut self, bytes: &[u8]) {
        match &mut self.reading {
            Reading::Start(_) => {}
            Reading::Bytes => {
                for &b in bytes {
                    self.text.push(b);
                }
            }
            Reading::Utf16 { big, odd } => {
                for &b in bytes {
                    match odd.take() {
                        None => *odd = Some(b),
                        Some(first) => {
                            let unit = if *big {
                                u16::from_be_bytes([first, b])
                            } else {
                                u16::from_le_bytes([first, b])
                            };
                            self.text.push(if unit < 0x80 { unit as u8 } else { b'?' });
                        }
                    }
                }
            }
        }
    }
}

/// Whether bytes in hand may be kept and given back under an `.xml` name.
pub(crate) fn xml_is_plain(bytes: &[u8]) -> bool {
    let mut scan = XmlScan::new();
    scan.feed(bytes);
    scan.finish()
}

/// Whether a path's name ends `.xml`, in any case: the only names this check is for.
pub(crate) fn names_xml(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("xml"))
}

/// A reader that checks what passes through it when `checked`, and fails with XML_NOT_PLAIN, at the latest on its last
/// read, for bytes that aren't plain: a file copied as it is read (a beside file, which may be large) is never read
/// twice, and the writer's failure path removes what it had written.
pub(crate) struct XmlGuard<R> {
    inner: R,
    scan: Option<XmlScan>,
}

impl<R> XmlGuard<R> {
    pub(crate) fn new(inner: R, checked: bool) -> Self {
        Self {
            inner,
            scan: checked.then(XmlScan::new),
        }
    }
}

impl<R: Read> Read for XmlGuard<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let read = self.inner.read(buf)?;
        if let Some(scan) = self.scan.as_mut() {
            scan.feed(&buf[..read]);
            let plain = if read == 0 {
                scan.finish()
            } else {
                scan.plain()
            };
            if !plain {
                return Err(std::io::Error::other(XML_NOT_PLAIN));
            }
        }
        Ok(read)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Standard base64, for the cases file (no crate for it in the app).
    fn base64(text: &str) -> Vec<u8> {
        let value = |c: u8| match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => panic!("not base64: {c}"),
        };
        let digits: Vec<u8> = text.bytes().filter(|c| *c != b'=').map(value).collect();
        let mut out = Vec::new();
        for chunk in digits.chunks(4) {
            let bits = chunk
                .iter()
                .enumerate()
                .fold(0u32, |all, (i, d)| all | (u32::from(*d) << (18 - 6 * i)));
            let bytes = bits.to_be_bytes();
            out.extend_from_slice(&bytes[1..chunk.len()]);
        }
        out
    }

    fn cases() -> Vec<(String, Vec<u8>, bool)> {
        let path: std::path::PathBuf = [
            env!("CARGO_MANIFEST_DIR"),
            "testdata",
            "xml-kind-cases.json",
        ]
        .iter()
        .collect();
        let list: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        list.as_array()
            .unwrap()
            .iter()
            .map(|case| {
                let bytes = match (case["text"].as_str(), case["base64"].as_str()) {
                    (Some(text), None) => text.as_bytes().to_vec(),
                    (None, Some(encoded)) => base64(encoded),
                    _ => panic!("a case has text or base64: {case}"),
                };
                (
                    case["name"].as_str().unwrap().to_owned(),
                    bytes,
                    case["plain"].as_bool().unwrap(),
                )
            })
            .collect()
    }

    #[test]
    fn gives_every_listed_case_its_verdict() {
        let cases = cases();
        assert!(cases.len() >= 25);
        assert!(cases.iter().any(|(_, _, plain)| *plain));
        assert!(cases.iter().any(|(_, _, plain)| !*plain));
        let wrong: Vec<&str> = cases
            .iter()
            .filter(|(_, bytes, plain)| xml_is_plain(bytes) != *plain)
            .map(|(name, _, _)| name.as_str())
            .collect();
        assert!(wrong.is_empty(), "{wrong:?}");
    }

    #[test]
    fn gives_the_same_verdict_however_the_bytes_are_cut() {
        // Every case in pieces of one to seven bytes, so each needle, mark and declaration lands across an edge.
        for (name, bytes, plain) in cases() {
            for size in 1..=7 {
                let mut scan = XmlScan::new();
                for piece in bytes.chunks(size) {
                    scan.feed(piece);
                }
                assert_eq!(scan.finish(), plain, "{name} in pieces of {size}");
            }
        }
    }

    /// A reader that hands out at most `most` bytes a read.
    struct Trickle<'a> {
        bytes: &'a [u8],
        most: usize,
    }

    impl Read for Trickle<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = self.bytes.len().min(self.most).min(buf.len());
            buf[..n].copy_from_slice(&self.bytes[..n]);
            self.bytes = &self.bytes[n..];
            Ok(n)
        }
    }

    #[test]
    fn a_guarded_read_fails_for_a_page_split_across_a_read_and_passes_plain_bytes_whole() {
        // The XHTML namespace across the edge of a 8 KiB read, after plain text.
        let mut page = b"<shots>".to_vec();
        page.resize(8192 - 10, b' ');
        page.extend_from_slice(b"<x:s xmlns:x=\"http://www.w3.org/1999/xhtml\"/></shots>");
        let mut out = Vec::new();
        let error = XmlGuard::new(
            Trickle {
                bytes: &page,
                most: 8192,
            },
            true,
        )
        .read_to_end(&mut out)
        .unwrap_err();
        assert_eq!(error.to_string(), XML_NOT_PLAIN);
        // The same bytes go through a guard that isn't checking (a name not ending .xml).
        out.clear();
        XmlGuard::new(
            Trickle {
                bytes: &page,
                most: 8192,
            },
            false,
        )
        .read_to_end(&mut out)
        .unwrap();
        assert_eq!(out, page);
        // A plain file comes through whole, a byte at a time.
        let plain = b"<?xml version=\"1.0\"?><shots project=\"Harbor Lights\"/>";
        out.clear();
        XmlGuard::new(
            Trickle {
                bytes: plain,
                most: 1,
            },
            true,
        )
        .read_to_end(&mut out)
        .unwrap();
        assert_eq!(out, plain);
        // A file shorter than the four bytes the start is read from is judged on the last read.
        assert!(XmlGuard::new(&[0u8, 0, 0][..], true)
            .read_to_end(&mut Vec::new())
            .is_ok());
        assert!(XmlGuard::new(&b"+ADw"[..], true)
            .read_to_end(&mut Vec::new())
            .is_err());
        let mut ended = XmlGuard::new(&b"<x"[..], true);
        assert_eq!(ended.read(&mut [0u8; 8]).unwrap(), 2);
        assert_eq!(ended.read(&mut [0u8; 8]).unwrap(), 0);
    }

    #[test]
    fn names_xml_in_any_case_only() {
        assert!(names_xml(Path::new("/Edits/Harbor Lights reel 1.xml")));
        assert!(names_xml(Path::new("Reel.XML")));
        assert!(!names_xml(Path::new("Reel.fcpxml")));
        assert!(!names_xml(Path::new("Reel.xml.txt")));
    }
}

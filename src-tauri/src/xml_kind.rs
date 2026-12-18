//! Whether an `.xml` file Assets keeps may be given back (Kevin, Dec 13 and 18): Save a copy writes one, and a
//! department's copy carries one beside it, only when its bytes aren't a web page, a drawing or an Office document. A
//! browser treats XHTML, SVG and MathML elements in a local `.xml` as live and runs their script, and Office opens its
//! own XML forms (`<?mso-application`, InfoPath's `<?mso-infoPathSolution`) as documents, so the name alone can't keep
//! "web pages and svg" off. The rule is the page's too (src/features/assets/xmlKind.ts); both are tested against one
//! list of cases (testdata/xml-kind-cases.json), so the two can't drift.
//!
//! The rule, in this order (Dec 18, after break-it reviews):
//! a. The bytes are read as ASCII: UTF-16 by its mark or its first `<` (each code unit over 0x7F as the character 0x80,
//!    which counts as a name's character, as a byte over 0x7F does), anything else byte by byte. A UTF-32, EBCDIC or
//!    UTF-7 start can't be read, so it isn't plain.
//! b. A control character other than tab, line feed and carriage return isn't plain: XML allows none, and ESC drives
//!    ISO-2022-JP, whose escapes print nothing and so could break a word the scan looks for but not the browser's.
//! c. An XML declaration must close within its first 1024 characters, and name no encoding or one of the six listed.
//! d. `<!` must start a comment, a CDATA section or the one DOCTYPE: no ENTITY, ATTLIST, ELEMENT or NOTATION anywhere,
//!    so an internal subset can't give an element a namespace or spell one through an entity. The DOCTYPE must be bare:
//!    `<!DOCTYPE`, white space, a name, white space or none, `>` (`<!DOCTYPE xmeml>`). No SYSTEM or PUBLIC identifier,
//!    no quoted literal, no internal subset: with an external subset or a parameter-entity reference, an undeclared
//!    entity isn't an error (XML 1.0, WFC Entity Declared) and a parser may drop it from an attribute value, so
//!    `x&bogus;html` could read as `xhtml`; and a public identifier a browser knows switches on its HTML entity table.
//!    A DOCTYPE not closed by the end of the file isn't plain.
//! e. Numeric character references are decoded, once, as a parser does (`&#38;#46;` is the text `&#46;`), so a
//!    namespace can't hide behind one.
//! f. A named reference (`&`, an XML name, `;`) isn't plain unless it is one of XML's five exactly as XML spells them,
//!    lower case (`&amp;` `&lt;` `&gt;` `&quot;` `&apos;`), wherever it is; the name is read before the text is
//!    lower-cased, upper-case letters as name characters. With a bare DOCTYPE or none (rule d), no external subset can
//!    exist, so any other one is a fatal error to every parser; the rule stays as a second lock, should a parser ever
//!    resolve or drop one anyway. An `&` without a name and `;` after it is left as it is.
//! g. The decoded text, without case, may not hold any of NEEDLES.
//!
//! Anything else is plain, text that isn't XML at all included. The check streams: every step keeps a bounded
//! few bytes of state (the declaration's 1024 at most), so a file is judged as it is copied, cut anywhere. rtf and
//! eps get no check: the download mark (mark.rs) is their protection.

use std::io::Read;
use std::path::Path;

/// Why such a file isn't written, word for word an `error.*` entry in en.ts (`error.xmlNotPlain`).
pub(crate) const XML_NOT_PLAIN: &str =
    "This XML file could open as a web page, a drawing or an Office document that runs code, so no copy is saved.";

/// The same, as the reason a department's copy failed (`error.xmlNotPlainReason`): beside.rs's own sentence already
/// says no copy was made.
pub(crate) const XML_NOT_PLAIN_REASON: &str =
    "This XML file could open as a web page, a drawing or an Office document that runs code.";

/// What the decoded text may not hold, lower case.
const NEEDLES: [&[u8]; 5] = [
    b"www.w3.org/1999/xhtml",
    b"www.w3.org/2000/svg",
    b"www.w3.org/1998/math/mathml",
    b"<?xml-stylesheet",
    b"<?mso-",
];

/// What may follow `<!`, lower case: a comment, a CDATA section, the DOCTYPE.
const DECLARATIONS: [&[u8]; 3] = [b"--", b"[cdata[", b"doctype"];

/// The encodings an XML declaration may name: those the ASCII reading above reads truly (`utf8` is a label browsers
/// take for UTF-8).
const ENCODINGS: [&[u8]; 6] = [
    b"utf-8",
    b"utf8",
    b"utf-16",
    b"us-ascii",
    b"iso-8859-1",
    b"windows-1252",
];

/// How far into the text an XML declaration must close.
const DECLARATION_MOST: usize = 1024;

/// A reference's value past every character there is: more digits change nothing, so none are kept.
const REFERENCE_MOST: u32 = 0x11_0000;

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

/// Where the decoding of a numeric character reference is (rule e). Only the value so far is kept, saturated, so a run
/// of leading zeros of any length needs no window.
#[derive(Clone, Copy)]
enum Reference {
    Idle,
    Ampersand,
    Hash,
    Hex { value: u32, digits: bool },
    Decimal { value: u32 },
}

/// The named references XML has without a DTD (rule f), exactly as XML spells them.
const XML_ENTITIES: [&[u8]; 5] = [b"amp", b"lt", b"gt", b"quot", b"apos"];

/// Where a named reference is (rule f): only its first five name characters are kept, since no allowed name is longer,
/// and whether there were more; so no window.
#[derive(Clone, Copy)]
enum Named {
    Idle,
    Ampersand,
    Name { kept: [u8; 5], length: usize },
}

/// Where the one DOCTYPE is, from its keyword to its `>` (rule d): only the step is kept, never the name, so a name of
/// any length needs no window.
#[derive(Clone, Copy, PartialEq)]
enum Doctype {
    /// Before the keyword, or after its `>`.
    Outside,
    /// Just after `<!DOCTYPE`: white space must follow.
    Keyword,
    /// White space before the name.
    BeforeName,
    Name,
    /// White space after the name: only more of it or `>` may follow.
    AfterName,
}

/// An XML name's first character: a letter in either case, `_`, `:`, or any past ASCII (the UTF-16 reading's 0x80
/// included).
const fn name_start(c: u8) -> bool {
    c.is_ascii_alphabetic() || c == b'_' || c == b':' || c >= 0x80
}

/// An XML name's other characters.
const fn name_char(c: u8) -> bool {
    name_start(c) || c.is_ascii_digit() || c == b'-' || c == b'.'
}

/// The decoded text's checks, one character at a time, so a file is checked as it streams.
struct Text {
    plain: bool,
    head: Vec<u8>,
    head_done: bool,
    /// The character before this one, lower case: a `<` starts a `<!`.
    previous: u8,
    /// What has followed a `<!` so far, until it is one of DECLARATIONS or can't become one.
    declaration: Option<Vec<u8>>,
    doctypes: u32,
    doctype: Doctype,
    reference: Reference,
    named: Named,
    /// The decoded text's last characters, lower case, where NEEDLES are looked for.
    window: Vec<u8>,
}

const fn space(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\r' | b'\n')
}

impl Text {
    fn push(&mut self, c: u8) {
        if !self.plain {
            return;
        }
        if c < 0x20 && !matches!(c, b'\t' | b'\n' | b'\r') {
            self.plain = false;
            return;
        }
        // Rule f compares names as they are written (`&LT;` isn't `&lt;`), so it reads the character before lower case.
        let raw = c;
        let c = c.to_ascii_lowercase();
        if !self.head_done {
            self.head.push(c);
            if self.head.len() >= DECLARATION_MOST || self.head.ends_with(b"?>") {
                self.close_head();
            }
        }
        self.declare(c);
        self.previous = c;
        self.name(raw);
        self.decode(c);
    }

    /// Rule f: a named reference other than XML's five, exactly, isn't plain. Read on the text as it is, not as decoded,
    /// since a parser resolves references once (`&#38;period;` is the text `&period;`), and not lower-cased.
    fn name(&mut self, c: u8) {
        self.named = match self.named {
            Named::Ampersand if name_start(c) => {
                let mut kept = [0u8; 5];
                kept[0] = c;
                Named::Name { kept, length: 1 }
            }
            Named::Name { mut kept, length } if name_char(c) => {
                if length < kept.len() {
                    kept[length] = c;
                }
                // Past six the count stops: a name that long is none of the five whatever follows.
                Named::Name {
                    kept,
                    length: (length + 1).min(kept.len() + 1),
                }
            }
            Named::Name { kept, length } if c == b';' => {
                self.plain &= length <= kept.len() && XML_ENTITIES.contains(&&kept[..length]);
                Named::Idle
            }
            _ if c == b'&' => Named::Ampersand,
            _ => Named::Idle,
        };
    }

    /// Rule d: what follows each `<!`, and the DOCTYPE to its `>`.
    fn declare(&mut self, c: u8) {
        if self.doctype != Doctype::Outside {
            self.doctype_step(c);
            return;
        }
        if let Some(seen) = self.declaration.as_mut() {
            seen.push(c);
            if let Some(whole) = DECLARATIONS.iter().find(|d| **d == seen.as_slice()) {
                if *whole == b"doctype" {
                    self.doctypes += 1;
                    self.plain &= self.doctypes == 1;
                    self.doctype = Doctype::Keyword;
                }
                self.declaration = None;
            } else if !DECLARATIONS.iter().any(|d| d.starts_with(seen)) {
                self.plain = false;
            }
        } else if self.previous == b'<' && c == b'!' {
            self.declaration = Some(Vec::with_capacity(8));
        }
    }

    /// Rule d: one character of the DOCTYPE after its keyword. Only the bare form is plain: white space, a name, white
    /// space or none, `>`; anything else (an identifier, a literal, a `[`) isn't.
    fn doctype_step(&mut self, c: u8) {
        self.doctype = match self.doctype {
            Doctype::Keyword | Doctype::BeforeName if space(c) => Doctype::BeforeName,
            Doctype::BeforeName if name_start(c) => Doctype::Name,
            Doctype::Name if name_char(c) => Doctype::Name,
            Doctype::Name | Doctype::AfterName if space(c) => Doctype::AfterName,
            Doctype::Name | Doctype::AfterName if c == b'>' => Doctype::Outside,
            _ => {
                self.plain = false;
                Doctype::Outside
            }
        };
    }

    /// Rule e: numeric character references decoded once; what they give, and everything else, goes on to `look`.
    /// A malformed reference goes on as a lone `&`: no needle holds `&` and none starts with `#`, `x`, a digit or a hex
    /// letter (each starts with `w` or `<`), so a needle can't begin in the characters dropped, and the verdict is the
    /// page's, which leaves the text as it is.
    fn decode(&mut self, c: u8) {
        loop {
            self.reference = match self.reference {
                Reference::Idle if c == b'&' => Reference::Ampersand,
                Reference::Idle => {
                    self.look(c);
                    Reference::Idle
                }
                Reference::Ampersand if c == b'#' => Reference::Hash,
                Reference::Hash if c == b'x' => Reference::Hex {
                    value: 0,
                    digits: false,
                },
                Reference::Hash if c.is_ascii_digit() => Reference::Decimal {
                    value: u32::from(c - b'0'),
                },
                Reference::Hex { value, .. } if c.is_ascii_hexdigit() => Reference::Hex {
                    value: (value * 16 + u32::from(hex_value(c))).min(REFERENCE_MOST),
                    digits: true,
                },
                Reference::Decimal { value } if c.is_ascii_digit() => Reference::Decimal {
                    value: (value * 10 + u32::from(c - b'0')).min(REFERENCE_MOST),
                },
                Reference::Hex {
                    value,
                    digits: true,
                }
                | Reference::Decimal { value }
                    if c == b';' =>
                {
                    self.look(
                        u8::try_from(value)
                            .ok()
                            .filter(|v| *v < 0x80)
                            .unwrap_or(b'?'),
                    );
                    Reference::Idle
                }
                _ => {
                    // Malformed: it goes on as it was (see above), and this character is read afresh.
                    self.look(b'&');
                    self.reference = Reference::Idle;
                    continue;
                }
            };
            return;
        }
    }

    /// One decoded character: the needles end where it does.
    fn look(&mut self, c: u8) {
        self.window.push(c.to_ascii_lowercase());
        if self.window.len() > 64 {
            self.window.drain(..32);
        }
        if NEEDLES.iter().any(|needle| self.window.ends_with(needle)) {
            self.plain = false;
        }
    }

    fn close_head(&mut self) {
        if !self.head_done {
            self.head_done = true;
            self.plain &= declaration_plain(&self.head);
        }
    }

    /// The end of the text: the declaration is judged if it hasn't been, and a `<!` or a DOCTYPE still unfinished isn't
    /// plain.
    fn finish(&mut self) {
        self.close_head();
        if self.declaration.take().is_some() || self.doctype != Doctype::Outside {
            self.plain = false;
        }
    }
}

fn hex_value(c: u8) -> u8 {
    match c {
        b'0'..=b'9' => c - b'0',
        _ => c - b'a' + 10,
    }
}

fn find(text: &[u8], needle: &[u8]) -> Option<usize> {
    text.windows(needle.len()).position(|w| w == needle)
}

/// Whether `head` (lower case, at most DECLARATION_MOST characters, ending at the first `?>`) starts with no XML
/// declaration, or with one that closes in it and names no encoding or one of ENCODINGS.
fn declaration_plain(head: &[u8]) -> bool {
    let Some(rest) = head.strip_prefix(b"<?xml") else {
        return true;
    };
    if !rest.first().copied().is_some_and(space) {
        return true;
    }
    let Some(end) = find(rest, b"?>") else {
        return false;
    };
    let declaration = &rest[..end];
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
                head: Vec::new(),
                head_done: false,
                previous: 0,
                declaration: None,
                doctypes: 0,
                doctype: Doctype::Outside,
                reference: Reference::Idle,
                named: Named::Idle,
                window: Vec::with_capacity(72),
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
        self.text.finish();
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
                            // Past ASCII, 0x80: a name's character as a byte over 0x7F is (rules d and f).
                            self.text.push(if unit < 0x80 { unit as u8 } else { 0x80 });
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

/// Whether a path's name ends `.xml`, in any case: the only names this check is for. Not trimmed, as the page's
/// `namesXml`.
pub(crate) fn names_xml(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("xml"))
}

/// A reader that checks what passes through it when `checked`, and fails with its refusal (XML_NOT_PLAIN unless
/// `refusing` says otherwise), at the latest on its last read, for bytes that aren't plain: a file copied as it is read
/// (a beside file, which may be large) is never read twice, and the writer's failure path removes what it had written.
pub(crate) struct XmlGuard<R> {
    inner: R,
    scan: Option<XmlScan>,
    refusal: &'static str,
}

impl<R> XmlGuard<R> {
    pub(crate) fn new(inner: R, checked: bool) -> Self {
        Self {
            inner,
            scan: checked.then(XmlScan::new),
            refusal: XML_NOT_PLAIN,
        }
    }

    /// The same guard failing with `refusal` (a department's copy gives its own reason, XML_NOT_PLAIN_REASON).
    pub(crate) fn refusing(self, refusal: &'static str) -> Self {
        Self { refusal, ..self }
    }
}

impl<R: Read> Read for XmlGuard<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let read = self.inner.read(buf)?;
        if let Some(scan) = self.scan.as_mut() {
            scan.feed(&buf[..read]);
            // Only a read with room that gets nothing is the end of the file: an empty buffer's 0 says nothing.
            let plain = if read == 0 && !buf.is_empty() {
                scan.finish()
            } else {
                scan.plain()
            };
            if !plain {
                return Err(std::io::Error::other(self.refusal));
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
        // A file shorter than the four bytes the start is read from is judged on the last read. Three NULs were plain
        // before Dec 18's rule b (control characters); they aren't now, and a short plain file still passes.
        assert!(XmlGuard::new(&[0u8, 0, 0][..], true)
            .read_to_end(&mut Vec::new())
            .is_err());
        assert!(XmlGuard::new(&b"<x/"[..], true)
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
    fn a_guarded_read_fails_for_a_reference_split_across_a_read() {
        // `&#46;` cut after its `&#`, and `&#000046;` inside its zeros, at a 8 KiB read's edge, in the XHTML namespace:
        // decoded as it streams.
        let mut page = b"<shots>".to_vec();
        let start = b"<script xmlns=\"http://www";
        page.resize(8192 - 2 - start.len(), b' ');
        page.extend_from_slice(
            b"<script xmlns=\"http://www&#46;w3.org/1999/xhtml\">alert(1)</script></shots>",
        );
        let mut cut = b"<shots>".to_vec();
        cut.resize(8192 - 4 - start.len(), b' ');
        cut.extend_from_slice(
            b"<script xmlns=\"http://www&#000046;w3.org/1999/xhtml\">alert(1)</script></shots>",
        );
        for (bytes, edge) in [(&page, &b"&#"[..]), (&cut, &b"&#00"[..])] {
            // Read as beside.rs copies, a full buffer at a time, so the first read ends inside the reference.
            let mut guard = XmlGuard::new(&bytes[..], true);
            let mut buffer = [0u8; 8192];
            assert_eq!(guard.read(&mut buffer).unwrap(), 8192);
            assert_eq!(&buffer[8192 - edge.len()..], edge);
            let error = loop {
                match guard.read(&mut buffer) {
                    Ok(0) => panic!("a reference split across a read passed"),
                    Ok(_) => {}
                    Err(error) => break error,
                }
            };
            assert_eq!(error.to_string(), XML_NOT_PLAIN);
        }
        // A department's copy gives its own reason.
        let error = XmlGuard::new(&page[..], true)
            .refusing(XML_NOT_PLAIN_REASON)
            .read_to_end(&mut Vec::new())
            .unwrap_err();
        assert_eq!(error.to_string(), XML_NOT_PLAIN_REASON);
    }

    #[test]
    fn an_empty_buffer_read_is_not_the_end_of_the_file() {
        // `<!` with nothing after it yet isn't plain at the end of a file, but a zero-length read isn't that end.
        let mut guard = XmlGuard::new(&b"<shots><!"[..], true);
        assert_eq!(guard.read(&mut [0u8; 9]).unwrap(), 9);
        assert_eq!(guard.read(&mut []).unwrap(), 0);
        assert!(guard.read(&mut [0u8; 8]).is_err());
        // An XML declaration not yet closed, the same.
        let mut guard = XmlGuard::new(&b"<?xml version=\"1.0\""[..], true);
        assert_eq!(guard.read(&mut [0u8; 32]).unwrap(), 19);
        assert_eq!(guard.read(&mut []).unwrap(), 0);
        assert!(guard.read(&mut [0u8; 8]).is_err());
    }

    #[test]
    fn a_guarded_read_judges_a_doctype_split_across_a_read() {
        // A DOCTYPE with a system identifier, cut inside its name (`<!DOCTYPE sho`) at a 8 KiB read's edge, so its
        // `SYSTEM` comes in the next read: refused as it streams.
        let head = b"<?xml version=\"1.0\"?>";
        let cut = b"<!DOCTYPE sho";
        let mut page = head.to_vec();
        page.resize(8192 - cut.len(), b' ');
        page.extend_from_slice(
            b"<!DOCTYPE shots SYSTEM \"harbor.dtd\"><shots project=\"Harbor Lights\"/>",
        );
        let mut guard = XmlGuard::new(&page[..], true);
        let mut buffer = [0u8; 8192];
        assert_eq!(guard.read(&mut buffer).unwrap(), 8192);
        assert_eq!(&buffer[8192 - cut.len()..], cut);
        let error = loop {
            match guard.read(&mut buffer) {
                Ok(0) => panic!("a DOCTYPE with an identifier split across a read passed"),
                Ok(_) => {}
                Err(error) => break error,
            }
        };
        assert_eq!(error.to_string(), XML_NOT_PLAIN);
        // A bare DOCTYPE cut after `<!DOCTYPE xm` passes whole.
        let cut = b"<!DOCTYPE xm";
        let mut plain = head.to_vec();
        plain.resize(8192 - cut.len(), b' ');
        plain.extend_from_slice(
            b"<!DOCTYPE xmeml>\n<xmeml version=\"5\"><name>Robin Vale</name></xmeml>\n",
        );
        let mut guard = XmlGuard::new(&plain[..], true);
        assert_eq!(guard.read(&mut buffer).unwrap(), 8192);
        assert_eq!(&buffer[8192 - cut.len()..], cut);
        let mut out = buffer.to_vec();
        guard.read_to_end(&mut out).unwrap();
        assert_eq!(out, plain);
        // A bare DOCTYPE never closed is refused at the end of the file.
        assert!(XmlGuard::new(&b"<!DOCTYPE shots"[..], true)
            .read_to_end(&mut Vec::new())
            .is_err());
    }

    #[test]
    fn decodes_each_reference_once_however_long() {
        let namespace = |spelled: &str| {
            format!("<shots><script xmlns=\"http://www{spelled}w3.org/1999/xhtml\">alert(1)</script></shots>")
        };
        assert!(!xml_is_plain(namespace("&#46;").as_bytes()));
        assert!(!xml_is_plain(namespace("&#x2e;").as_bytes()));
        assert!(!xml_is_plain(namespace("&#X2E;").as_bytes()));
        assert!(!xml_is_plain(
            namespace(&format!("&#{}46;", "0".repeat(10_000))).as_bytes()
        ));
        assert!(xml_is_plain(namespace("&#38;#46;").as_bytes()));
        assert!(xml_is_plain(namespace("&#46").as_bytes()));
        assert!(xml_is_plain(namespace("&#x;").as_bytes()));
        assert!(xml_is_plain(namespace("&#4294967342;").as_bytes()));
    }

    #[test]
    fn takes_only_the_five_xml_named_references_wherever_they_are() {
        let namespace = |spelled: &str| {
            format!("<shots><script xmlns=\"http://www{spelled}w3.org/1999/xhtml\">alert(1)</script></shots>")
        };
        assert!(!xml_is_plain(namespace("&period;").as_bytes()));
        assert!(!xml_is_plain(namespace("&PERIOD;").as_bytes()));
        // A reference resolves once: `&#38;period;` is the text `&period;`, and without its `;` it is no reference.
        assert!(xml_is_plain(namespace("&#38;period;").as_bytes()));
        assert!(xml_is_plain(namespace("&period").as_bytes()));
        let text = |body: &str| format!("<shots><note>{body}</note></shots>");
        for name in ["amp", "lt", "gt", "quot", "apos"] {
            assert!(
                xml_is_plain(text(&format!("Harbor &{name}; Lights")).as_bytes()),
                "{name}"
            );
        }
        // XML's five are lower case only (Dec 18, fourth review): `&AMP;` and `&Quot;` are no more theirs than `&LT;`.
        for name in [
            "AMP", "Quot", "ampx", "am", "nbsp", "a:b", "é", "_x", "r.d-1",
        ] {
            assert!(
                !xml_is_plain(text(&format!("Harbor &{name}; Lights")).as_bytes()),
                "{name}"
            );
        }
        // Not a name after the `&`: left as it is.
        for body in ["fish & chips", "&1x;", "&-x;", "&;", "&&amp;"] {
            assert!(xml_is_plain(text(body).as_bytes()), "{body}");
        }
    }

    #[test]
    fn a_guarded_read_fails_for_a_named_reference_split_across_a_read() {
        // `&period;` cut after `&per` at a 8 KiB read's edge, under a bare DOCTYPE: judged as it streams.
        let mut page = b"<!DOCTYPE shots><shots>".to_vec();
        let start = b"<script xmlns=\"http://www&per";
        page.resize(8192 - start.len(), b' ');
        page.extend_from_slice(
            b"<script xmlns=\"http://www&period;w3.org/1999/xhtml\">alert(1)</script></shots>",
        );
        let mut guard = XmlGuard::new(&page[..], true);
        let mut buffer = [0u8; 8192];
        assert_eq!(guard.read(&mut buffer).unwrap(), 8192);
        assert_eq!(&buffer[8192 - 4..], b"&per");
        let error = loop {
            match guard.read(&mut buffer) {
                Ok(0) => panic!("a named reference split across a read passed"),
                Ok(_) => {}
                Err(error) => break error,
            }
        };
        assert_eq!(error.to_string(), XML_NOT_PLAIN);
        // XML's own `&amp;` cut after its `&a` passes whole.
        let mut plain = b"<shots><note>".to_vec();
        plain.resize(8192 - 2, b' ');
        plain.extend_from_slice(b"&amp; Robin Vale</note></shots>");
        let mut guard = XmlGuard::new(&plain[..], true);
        assert_eq!(guard.read(&mut buffer).unwrap(), 8192);
        assert_eq!(&buffer[8192 - 2..], b"&a");
        let mut out = buffer.to_vec();
        guard.read_to_end(&mut out).unwrap();
        assert_eq!(out, plain);
    }

    #[test]
    fn names_xml_in_any_case_only() {
        assert!(names_xml(Path::new("/Edits/Harbor Lights reel 1.xml")));
        assert!(names_xml(Path::new("Reel.XML")));
        assert!(!names_xml(Path::new("Reel.fcpxml")));
        assert!(!names_xml(Path::new("Reel.xml.txt")));
        // Not trimmed, as the page's namesXml: a name ending in a space doesn't end .xml.
        assert!(!names_xml(Path::new("Reel.xml ")));
    }
}

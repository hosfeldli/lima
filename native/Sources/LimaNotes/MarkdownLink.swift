import Foundation

/// Markdown links Lima writes, `[label](address)`. Notes read an address up
/// to the first ")" or space, so an address holding either would end early
/// and the rest would become Markdown of its own (a link, an image, a
/// mention). The browser's writers use `ui/markdown-link.sys.mjs`.
public enum MarkdownLink {
    /// `address` safe inside `[…](here)`: ( ) < > and whitespace
    /// percent-encoded, so it stays one address that opens the same page.
    public static func target(_ address: String) -> String {
        var out = ""
        for scalar in address.unicodeScalars {
            if scalar == "(" || scalar == ")" || scalar == "<" || scalar == ">" || CharacterSet.whitespacesAndNewlines.contains(scalar) {
                for byte in String(scalar).utf8 { out += String(format: "%%%02X", byte) }
            } else {
                out.unicodeScalars.append(scalar)
            }
        }
        return out
    }

    /// `text` safe as a link's label: brackets become parentheses, lines join.
    public static func label(_ text: String) -> String {
        text.replacingOccurrences(of: "[", with: "(").replacingOccurrences(of: "]", with: ")")
            .split(whereSeparator: \.isNewline).joined(separator: " ")
    }

    public static func link(_ label: String, _ address: String) -> String {
        "[\(Self.label(label))](\(target(address)))"
    }
}

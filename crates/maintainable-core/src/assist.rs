//! Which commits say an AI assistant helped write them.
//!
//! Only what the commit itself states counts: a `Co-authored-by`,
//! `Assisted-by` or `Generated-by` trailer, a "Generated with" line, or a
//! bot author, naming a known assistant. A commit that says nothing is
//! unknown, never "written by a person".

/// Words to look for, and the name to show for each.
const ASSISTANTS: &[(&str, &str)] = &[
    ("claude", "Claude"),
    ("anthropic", "Claude"),
    ("copilot", "Copilot"),
    ("cursor", "Cursor"),
    ("chatgpt", "ChatGPT"),
    ("codex", "Codex"),
    ("openai", "OpenAI"),
    ("gemini", "Gemini"),
    ("aider", "Aider"),
    ("devin", "Devin"),
    ("windsurf", "Windsurf"),
    ("codeium", "Codeium"),
    ("amazon q", "Amazon Q"),
    ("amazonq", "Amazon Q"),
    ("tabnine", "Tabnine"),
    ("cody", "Cody"),
    ("jules", "Jules"),
];

/// Also first names, so they count only next to a sign of a bot.
const PERSON_NAMES: &[&str] = &["cody", "devin", "jules"];

const TRAILERS: &[&str] = &["co-authored-by:", "assisted-by:", "generated-by:", "ai-assisted-by:"];

fn named(text: &str) -> Option<&'static str> {
    let text = text.to_lowercase();
    let botlike = text.contains("bot") || text.contains("noreply");
    let whole_word = |word: &str| {
        text.match_indices(word).any(|(at, _)| {
            let before = text[..at].chars().next_back();
            let after = text[at + word.len()..].chars().next();
            !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
        })
    };
    ASSISTANTS
        .iter()
        .find(|(word, _)| whole_word(word) && (botlike || !PERSON_NAMES.contains(word)))
        .map(|(_, name)| *name)
}

/// The assistant a commit names, if any.
pub fn assistant(message: &str, author_name: &str, author_email: &str) -> Option<&'static str> {
    for line in message.lines() {
        let lower = line.trim().to_lowercase();
        let lower = lower.trim_start_matches(|c: char| !c.is_alphanumeric());
        if TRAILERS.iter().any(|t| lower.starts_with(t)) || lower.starts_with("generated with") {
            if let Some(name) = named(lower) {
                return Some(name);
            }
        }
    }
    let author = format!("{author_name} {author_email}");
    if author.contains("[bot]") || author.to_lowercase().contains("agent") {
        return named(&author);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_trailers_and_bots() {
        assert_eq!(assistant("Fix\n\nCo-authored-by: Claude <noreply@anthropic.com>", "a", "a@x"), Some("Claude"));
        assert_eq!(assistant("Add\n\n🤖 Generated with [Claude Code](https://claude.com)", "a", "a@x"), Some("Claude"));
        assert_eq!(assistant("Add\n\nAssisted-by: GitHub Copilot", "a", "a@x"), Some("Copilot"));
        assert_eq!(assistant("Init", "Copilot", "198982749+Copilot@users.noreply.github.com [bot]"), Some("Copilot"));
        assert_eq!(assistant("Init", "cursor agent", "cursoragent@cursor.com"), Some("Cursor"));
        // A person who shares a word with an assistant, or a message that only mentions one.
        assert_eq!(assistant("Co-authored-by: Jules Verne <j@x>", "a", "a@x"), None);
        assert_eq!(assistant("Co-authored-by: google-labs-jules[bot] <x@users.noreply.github.com>", "a", "a@x"), Some("Jules"));
        assert_eq!(assistant("Ask Claude about this later", "a", "a@x"), None);
        assert_eq!(assistant("Co-authored-by: Ana <ana@x>", "a", "a@x"), None);
        assert_eq!(assistant("Co-authored-by: Codyson <c@x>", "a", "a@x"), None);
    }
}

// expect Parser.next_token: cyc=8 cog=7 nest=3 sloc=16 params=1
impl Parser {
    fn next_token(&mut self, input: &str) -> Option<Token> {
        while let Some(c) = self.peek() {
            match c {
                ' ' | '\t' => self.bump(),
                '0'..='9' => {
                    if self.strict && c == '0' {
                        return None;
                    }
                    return Some(self.number());
                }
                c if c.is_alphabetic() => return Some(self.ident()),
                _ => return None,
            }
        }
        None
    }
}

// expect depth: cyc=2 cog=3 nest=1 sloc=7 params=1
fn depth(node: &Node) -> usize {
    if node.children.is_empty() {
        1
    } else {
        1 + node.children.iter().map(|c| depth(c)).max().unwrap_or(0)
    }
}

// Calling another type's method of the same name is not recursion.
// expect Stack.len: cyc=1 cog=0 nest=0 sloc=3 params=0
impl Stack {
    fn len(&self) -> usize {
        self.items.len()
    }
}

// expect Tree.size: cyc=1 cog=1 nest=0 sloc=3 params=0
impl Tree {
    fn size(&self) -> usize {
        1 + self.children.iter().map(|c| c.size()).sum::<usize>() + Self::size(self)
    }
}

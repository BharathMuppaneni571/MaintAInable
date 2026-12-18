//! Prints every function the extractor finds in a file. Development aid.
fn main() -> anyhow::Result<()> {
    for path in std::env::args().skip(1) {
        let p = std::path::Path::new(&path);
        let spec = maintainable_core::lang::for_path(p).ok_or_else(|| anyhow::anyhow!("unsupported: {path}"))?;
        let src = std::fs::read(p)?;
        let f = maintainable_core::extract::extract(spec, &src)?;
        println!("== {path} ({}, sloc {}, errors {:.2})", f.lang, f.sloc, f.error_ratio);
        for func in f.functions {
            let m = func.metrics;
            println!(
                "  {:<28} L{}:{}-{}:{}  cyc {:>2} cog {:>2} nest {} sloc {:>3} params {} fp {}",
                func.qualified_name, func.range.start_line, func.range.start_char, func.range.end_line, func.range.end_char,
                m.cyclomatic, m.cognitive, m.nesting, m.sloc, m.params, func.fingerprints.len()
            );
            for i in func.increments {
                println!("      L{:<3} +{} {}{}", i.line, i.points, i.reason, if i.nesting > 0 { format!(" (nesting {})", i.nesting) } else { String::new() });
            }
        }
    }
    Ok(())
}

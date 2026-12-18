//! A health badge as an SVG file, for a README. Made on this computer, with
//! no online badge service.

/// Width of a string in the badge font, close enough for 11px Verdana.
fn text_width(s: &str) -> u32 {
    s.chars().map(|c| if c.is_ascii_digit() || c.is_ascii_uppercase() { 7 } else if c == ' ' { 3 } else { 6 }).sum()
}

/// Green from 75, amber from 50, red below.
pub fn color(health: u32) -> &'static str {
    match health {
        75.. => "#2ea043",
        50..=74 => "#bf8700",
        _ => "#cf222e",
    }
}

pub fn svg(health: u32) -> String {
    let label = "maintainability";
    let value = health.to_string();
    let (lw, vw) = (text_width(label) + 12, text_width(&value) + 12);
    let w = lw + vw;
    let fill = color(health);
    let (lx, vx) = (lw * 5, (lw + vw / 2) * 10);
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="20" role="img" aria-label="{label}: {value}">
<title>{label}: {value}</title>
<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>
<clipPath id="r"><rect width="{w}" height="20" rx="3" fill="#fff"/></clipPath>
<g clip-path="url(#r)"><rect width="{lw}" height="20" fill="#555"/><rect x="{lw}" width="{vw}" height="20" fill="{fill}"/><rect width="{w}" height="20" fill="url(#s)"/></g>
<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="110">
<text x="{lx}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)">{label}</text><text x="{lx}" y="140" transform="scale(.1)">{label}</text>
<text x="{vx}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)">{value}</text><text x="{vx}" y="140" transform="scale(.1)">{value}</text>
</g>
</svg>
"##
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn badge_names_the_health_and_colors_it() {
        let s = svg(72);
        assert!(s.starts_with("<svg") && s.contains("maintainability: 72") && s.contains(color(72)));
        assert_eq!(color(90), "#2ea043");
        assert_eq!(color(49), "#cf222e");
    }
}

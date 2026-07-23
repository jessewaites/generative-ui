// Every material — built-in or user-created — shares this scaffold so the page
// LAYOUT and text stay intact and only the surfaces change. Users supply just
// the material description (e.g. "stained glass with lead came outlines") and
// this wraps it, so nobody has to repeat the boilerplate.
export function buildPrompt(material) {
  return `Re-render this exact webpage in ${material}. Keep the identical layout — every panel, button, image, and line of text stays in its exact original position and stays readable. Change only the surfaces and materials; don't rearrange, add, or remove anything.`;
}

// `material` is the short, human-facing description shown/edited in the UI.
// `prompt` (derived below) is the full text sent to fal.
const MATERIALS = [
  { id: "felt-craft", label: "Felt Craft", material: "handmade felt: soft stitched wool with visible blanket-stitch edges and fuzzy fibers" },
  { id: "play-doh", label: "Play-Doh", material: "Play-Doh clay: smooth molded modeling clay in bright colors with soft fingerprint texture" },
  { id: "the-simpsons", label: "The Simpsons", material: "The Simpsons cartoon style: flat bright cel colors, thick black outlines, the signature yellow palette, and hand-drawn 2D shapes and lettering" },
  { id: "toy-story", label: "Toy Story", material: "Pixar Toy Story 3D render: glossy molded plastic toys under warm cinematic lighting" },
  { id: "lego", label: "LEGO", material: "LEGO: studded plastic bricks and plates in bright molded colors, with all text, icons, and logos printed cleanly onto smooth flat LEGO tiles" },
  { id: "oil-painting", label: "Oil Painting", material: "an oil painting: thick visible brushstrokes and rich impasto with painterly light" },
  { id: "watercolor", label: "Watercolor", material: "a watercolor painting: soft translucent washes and visible paper texture" },
  { id: "cyberpunk", label: "Cyberpunk", material: "a neon cyberpunk look: glowing magenta-and-cyan neon edges, dark rain-slick surfaces, and holographic panels" },
  { id: "claymation", label: "Claymation", material: "stop-motion claymation: sculpted plasticine with soft thumbprint texture" },
  { id: "x-ray", label: "X-Ray", material: "a glowing X-ray blueprint: luminous translucent cyan-and-white radiographic outlines on a deep dark background" },
  { id: "cardboard", label: "Cardboard", material: "cardboard craft: corrugated brown cardboard cut-outs held together with tape and glue" },
  { id: "knitted", label: "Knitted", material: "knitted wool: chunky knit-and-purl yarn stitches with fair-isle coloring" },
  { id: "paper-diorama", label: "Paper Diorama", material: "a layered paper-cut diorama: stacked cardstock layers with soft paper shadows" },
  { id: "sticker-book", label: "Sticker Book", material: "glossy die-cut stickers: bold outlines, white sticker borders, and a shiny vinyl sheen" },
  { id: "wood", label: "Wood", material: "carved and inlaid wood: an assortment of natural woods (pale birch, honey oak, rich walnut, dark ebony) with visible wood grain, carved edges, and marquetry inlay" },
  { id: "metal", label: "Metal", material: "machined metal: brushed aluminum panels and polished chrome accents with milled edges, countersunk screws in the corners, and every piece of text, icon, and logo crisply laser-etched or engraved into the surface, catching soft studio reflections" },
  { id: "stained-glass", label: "Stained Glass", material: "stained glass: vivid jewel-toned glass panes separated by dark leaded came lines, softly backlit so the colors glow, with text and logos painted onto the glass in crisp opaque enamel" },
  { id: "marble", label: "Marble", material: "carved marble: polished white Carrara stone with grey veining, panels as raised bas-relief slabs, and text and icons chiseled into the stone and darkened with gold leaf inlay" },
  { id: "mosaic", label: "Mosaic", material: "ceramic mosaic: small glazed tiles in rich colors with visible grout lines, panels outlined in contrasting tile borders, and text rendered in tiny dark tesserae so it stays sharp" },
  { id: "gingerbread", label: "Gingerbread", material: "gingerbread and royal icing: baked cookie panels with piped white icing outlines and lettering, gumdrop and candy-button accents, on a dusting of powdered sugar" },
  { id: "chocolate", label: "Chocolate", material: "molded chocolate: glossy tempered dark, milk, and white chocolate bars with beveled segments, text and logos embossed into the surface like a premium chocolate mold" },
  { id: "circuit-board", label: "Circuit Board", material: "a printed circuit board: green solder-mask panels with gold traces routing between elements, chips and components as buttons, and all text silkscreened in crisp white like PCB labeling" },
  { id: "fairy-garden", label: "Fairy Garden", material: "a whimsical fairy garden: beds of soft green moss as panels, spotted mushroom caps and acorns as buttons, pebble borders, tiny glowing lanterns, and text hand-painted in white on little wooden signposts" },
  { id: "pressed-flowers", label: "Pressed Flowers", material: "a botanist's field journal: pressed dried flowers and leaves arranged on cream parchment, panels as taped-down specimen cards, and all text handwritten in fine sepia ink like careful field notes" },
  { id: "paper-collage", label: "Paper Collage", material: "a hand-painted tissue-paper collage in the style of a beloved children's book: torn and cut painted-paper shapes with visible brushstroke texture in bright cheerful colors, layered with subtle shadows, and text cut from dark painted paper in crisp letterforms" },
  { id: "great-wave", label: "The Great Wave", material: "the style of Hokusai's woodblock print The Great Wave off Kanagawa: deep Prussian-blue ukiyo-e ocean swelling and crashing across the page, towering waves curling into clawed white sea-foam fingers that spray between the panels, panels riding the swell like wooden fishing boats, a distant snow-capped Mount Fuji on the horizon, flat woodblock ink colors with visible print grain and delicate outlines, and all text brushed in crisp dark sumi ink" },
];

export const STYLES = MATERIALS
  .map((m) => ({ ...m, prompt: buildPrompt(m.material) }))
  .sort((a, b) => a.label.localeCompare(b.label)); // dropdown stays alphabetized

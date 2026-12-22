/** The sites on the home globe. Each one gets a fixed place from its name: add or remove sites freely. */
export interface Site {
  name: string;
  url: string;
  note: string;
  /** Relative URL of a longer case study, when the site has one. */
  caseStudy?: string;
}

export const SITES: Site[] = [
  {
    name: "Comp",
    url: "https://www.compstud.io",
    note: "A modular compositing tool for pictures and video.",
    caseStudy: "/projects/comp-studio/",
  },
  { name: "Clicker Code", url: "https://coder.pantoine.com", note: "An incremental game set in a terminal." },
  { name: "Gauche / Droite", url: "https://gauchedroite.pantoine.com", note: "Ten words to sort into left or right." },
  { name: "Transit Flow", url: "https://github.com/gimk/transit-flow", note: "A street-design simulation of a Paris crossroads." },
  {
    name: "Colors",
    url: "https://colors.pantoine.com",
    note: "A tint and shade palette builder driven by curves in OKLCH.",
    caseStudy: "/projects/colors-studio/",
  },
  {
    name: "Dither Studio",
    url: "https://studio.pantoine.com",
    note: "A brutalist dithering and raster studio in the browser.",
    caseStudy: "/projects/dither-studio/",
  },
  {
    name: "Photos",
    url: "https://photos.pantoine.com",
    note: "A home I designed and built for my photographs.",
    caseStudy: "/projects/photo-portfolio/",
  },
  {
    name: "Pixel Looks",
    url: "https://pixelooks.pantoine.com",
    note: "An archive of photo looks.",
    caseStudy: "/projects/photo-portfolio/#pixel-looks-pixelookspantoinecom",
  },
  {
    name: "Antoine's Kitchen",
    url: "https://recipes.pantoine.com",
    note: "My own cooking recipes, with notes and timers.",
    caseStudy: "/projects/photo-portfolio/#antoines-kitchen-recipespantoinecom",
  },
];

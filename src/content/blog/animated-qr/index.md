---
title: "QR codes that move"
description: "Animated QR codes where every frame still scans, and the small library I wrote to make them."
date: "2026-12-18"
---

Most QR codes have room to spare. A short URL uses only part of what a code can hold, and the standard fills the rest with padding bytes that scanners skip. I wanted to draw something in that space, so I wrote animated-qr, a small library that plays an animation in the padding while every frame stays a valid code.

Here are four of them. Point your phone at one, at any moment, and it opens the site.

<figure class="qr-examples">
  <a href="https://info.cern.ch"><animated-qr text="https://info.cern.ch" pattern="wave" size="150" label="QR code for info.cern.ch"></animated-qr><span>The first website</span></a>
  <a href="https://www.wikipedia.org"><animated-qr text="https://www.wikipedia.org" pattern="ripple" size="150" label="QR code for wikipedia.org"></animated-qr><span>Wikipedia</span></a>
  <a href="https://www.spacejam.com/1996/"><animated-qr text="https://www.spacejam.com/1996/" pattern="spiral" size="150" label="QR code for the 1996 Space Jam site"></animated-qr><span>Space Jam, 1996</span></a>
  <a href="https://archive.org"><animated-qr text="https://archive.org" pattern="life" size="150" label="QR code for archive.org"></animated-qr><span>Internet Archive</span></a>
</figure>

## How it works

A QR code is a grid of modules, divided into four parts:

<img src="/blogfiles/animated-qr-anatomy.svg" alt="A version 5 QR code with each zone in a colour: fixed patterns in grey, the text in blue, the animated filler in orange, error correction in purple"/>

The standard fixes the grey parts: the three finder squares, the timing lines and the format bits. Your text is in blue. Neither part ever changes. Orange is the filler padding that scanners ignore, and that's where the animation draws. Purple is the error correction, computed from all of the data, filler included.

On each frame, a pattern function says which filler modules should be dark. The library undoes the QR mask to find the padding bytes that give that picture, then computes the Reed–Solomon error correction again. That's why the purple area flickers like noise while the orange area shows a clean wave. Every frame is a complete code, so a camera always reads the same URL.

Shorter text leaves more room. With a short URL at version 5, about 38% of the code can move. A 62-character URL with a query string drops that to 13%.

## Using it

It's on npm and has no dependencies:

```bash
npm install animated-qr
```

```ts
import { animateQr } from "animated-qr";

animateQr(document.querySelector("canvas"), {
  text: "https://example.com",
  pattern: "wave",
});
```

Without a build step, you can load the web component from a CDN instead:

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/animated-qr@0.1/dist/element.js"></script>
<animated-qr text="https://example.com" pattern="ripple"></animated-qr>
```

It comes with four patterns: wave, ripple, spiral and Conway's Game of Life. You can also write your own as a function of x, y and time. The loop pauses when the code is off screen, and it shows a still frame to readers who turned on reduced motion.

I also use it on this site: project pages that work on a phone get a small QR tag in the bottom corner.

The code is on [GitHub](https://github.com/gimk/animated-qr), the package is on [npm](https://www.npmjs.com/package/animated-qr), and the [live demo](https://www.pantoine.com/animated-qr/) lets you try your own text, patterns and colours.

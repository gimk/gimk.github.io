---
title: "QR codes that move?"
description: "How to make animated QR codes that you can still scan with your phone."
date: "2026-12-18"
mobileURL: "https://github.com/gimk/animated-qr"
qrcode: true
---

Most QR codes have more room than they need, because a short link fills only a part of the code and the rest is filled with spare bits that your phone skips when it reads it. I wanted to draw something in that spare space, so I wrote animated-qr, a small library that plays an animation inside a QR code while the code keeps working at every moment.

You can pick up your phone and try it with the codes below.

<figure class="qr-examples">
  <a href="https://info.cern.ch"><animated-qr text="https://info.cern.ch" pattern="wave" ecl="L" size="150" label="QR code for info.cern.ch"></animated-qr><span>The first website</span></a>
  <a href="https://www.wikipedia.org"><animated-qr text="https://www.wikipedia.org" pattern="ripple" ecl="L" size="150" label="QR code for wikipedia.org"></animated-qr><span>Wikipedia</span></a>
  <a href="https://www.spacejam.com/1996/"><animated-qr text="https://www.spacejam.com/1996/" pattern="spiral" ecl="L" size="150" label="QR code for the 1996 Space Jam site"></animated-qr><span>Space Jam, 1996</span></a>
  <a href="https://archive.org"><animated-qr text="https://archive.org" pattern="blobs" ecl="L" size="150" label="QR code for archive.org"></animated-qr><span>Internet Archive</span></a>
</figure>

## How it works

A QR code is a grid of small black and white squares, and those squares are split into four parts:

<figure class="qr-anatomy">
  <animated-qr text="https://example.com" pattern="wave" ecl="L" min-version="5" size="260" function-color="#334155" content-color="#1d4ed8" filler-color="#c2410c" error-correction-color="#6d28d9" label="Animated version 5 QR code with each zone in a colour: fixed patterns in grey, your data in blue, animated filler in orange, error correction in purple"></animated-qr>
  <figcaption class="qr-anatomy-legend">
    <ul class="qr-anatomy-zones">
      <li><span class="qr-swatch" style="background:#334155" aria-hidden="true"></span><div><strong>Fixed patterns</strong><p>Finder squares, timing, alignment, format. Never change.</p></div></li>
      <li><span class="qr-swatch" style="background:#1d4ed8" aria-hidden="true"></span><div><strong>Your data</strong><p>Mode, length and the bytes of your text. Never change.</p></div></li>
      <li><span class="qr-swatch" style="background:#c2410c" aria-hidden="true"></span><div><strong>Filler</strong><p>Unused padding bytes. Your animation draws here.</p></div></li>
      <li><span class="qr-swatch" style="background:#6d28d9" aria-hidden="true"></span><div><strong>Error correction</strong><p>Reed–Solomon bytes. Calculated again each frame.</p></div></li>
    </ul>
  </figcaption>
</figure>

The grey parts are the same in every QR code, and the three big squares in the corners help your phone find the code and see which way up it is. The blue part holds your link, so it stays the same for as long as the link does. The orange part is spare space that the code has to fill with something, and since your phone skips it when it reads the code, it is a good place to draw an animation. The purple part is a kind of safety net that lets your phone read the code even when a part of it is dirty or hidden, and because it depends on everything else in the code, it has to change each time the orange part changes.

To play the animation, the library draws a new picture in the orange part many times a second, and each time it calculates the purple safety net again so that it matches the new picture. That is why the purple part flickers like static on an old TV while the orange part shows a clean shape. Because every single picture is a complete QR code, your phone reads the same link whatever moment it catches.

The shorter your link, the more space there is to draw in: with a short link, more than a third of the code can move, but a long link of about 60 characters can leave as little as 13%.

## Using it

If you build websites, you can install it from npm, and it does not need any other package to work:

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

If your site has no build step, you can load it from a CDN instead and write the code straight into your HTML:

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/animated-qr@0.1/dist/element.js"></script>
<animated-qr text="https://example.com" pattern="ripple"></animated-qr>
```

It comes with four patterns, called wave, ripple, spiral and blobs, and you can also draw your own with a small function. The animation stops while the code is off the screen, and people who turn off animations on their device see a still picture instead.

I also use it on this site, where each project page that works on a phone has a small QR code in the bottom corner, so that you can open the project on your phone in one step.

The code is on [GitHub](https://github.com/gimk/animated-qr), the package is on [npm](https://www.npmjs.com/package/animated-qr), and on the [live demo](https://www.pantoine.com/animated-qr/) you can try your own link, patterns and colours.

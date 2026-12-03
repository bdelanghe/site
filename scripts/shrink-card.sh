#!/usr/bin/env bash
# Shrink og:image social cards in place (site#286).
#
#   nix develop .#cards --command bash scripts/shrink-card.sh assets/cards/*.png
#
# Chrome's --screenshot writes an unoptimised 8-bit RGBA PNG: about 620 KB for a
# 1200x630 card whose alpha channel is unused. Each card is flat type on a
# two-stop gradient, so a 24-colour palette with dithering keeps it visually the
# same at 43-51 KB, near the brand lockup's 34 KB. Three passes:
#
#   1. oxipng --strip all   lossless. Drops colour-space chunks so the pixel
#                           values stay the CSS sRGB colours the card was drawn
#                           in. Left in, a gAMA 2.2 chunk makes pngquant convert
#                           the darks to sRGB and shift them by up to 5 levels.
#   2. pngquant 24          palette quantisation with Floyd-Steinberg dithering,
#                           so the gradients don't band.
#   3. oxipng -o max        lossless recompression of the palette image.
#
# A different card design (a photo, many colours) needs this revisited, not just a
# bigger budget. scripts/check-card-budget.mjs fails any card over its budget.
set -euo pipefail

for png in "$@"; do
  before=$(wc -c < "$png")
  oxipng --quiet --strip all "$png"
  pngquant --speed 1 --strip --force --ext .png 24 -- "$png"
  oxipng --quiet --opt max --strip safe "$png"
  echo "shrunk $png: $before -> $(wc -c < "$png") bytes"
done

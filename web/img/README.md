# App icons

`icon.svg` (also the favicon) and `icon-maskable.svg` are the sources. The PNGs the app
manifest lists are rendered from them with librsvg:

```sh
rsvg-convert -w 192 -h 192 icon.svg -o icon-192.png
rsvg-convert -w 512 -h 512 icon.svg -o icon-512.png
rsvg-convert -w 512 -h 512 icon-maskable.svg -o icon-maskable-512.png
```

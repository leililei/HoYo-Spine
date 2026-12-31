# HoYo-Spine
Collections of web event spines made by HoYo  
note: there are not all spines used on following events  
   
if you have a request, feel free to tell me it  

## Current supports
- [Honkai: StarRail](SR)
- [Genshin Imapct / Yuanshen](GI)
- [Zenless Zone Zero](ZZZ)
- [Honkai Impact 3rd / BH3](HI3)
- [Honkai: Nexus Anima / YYJL](HNA)
- [HoYoLab](HoYoLab)
- [Miyoushe](Miyoushe)
- [Others](Others)

## How to see spine?
you can see rendered spine with [Skeleton Viewer](https://en.esotericsoftware.com/spine-skeleton-viewer)

![image](https://github.com/user-attachments/assets/3d71115d-a7f9-4f0d-9994-7af24a0112e4)

## Anime Archive

The `pages` branch publishes a Manifest v1 tree for
[Anime Archive](https://github.com/leililei/anime-archive) with a single
`spine` category. An item id is the resource directory path relative to the
repository root with `/` replaced by `_` (for example `SR/Home/4.8/艾莲` →
`SR_Home_4.8_艾莲`); when one directory holds several skeletons, the skeleton
name is appended. The original assets stay on `main` and are referenced via
the jsDelivr `@main` base URI, so they are not duplicated on `pages`.

Regenerate the manifest tree into a checkout of the `pages` branch:

```bash
node scripts/build-anime-archive.mjs --out <pages-dir>
```

Entries whose atlas or textures are incomplete are skipped and listed in the
script output.

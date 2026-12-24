# MKV to MP4 for TV

A web page that turns MKV videos into MP4 files that TVs can open. It runs in the browser, and the video never leaves the device.

- Copies the picture without quality loss when it can, which is fast.
- **TV safe** converts the picture to H.264, 8-bit, up to 1080p, for TVs that can't play H.265, VP9 or AV1.
- Turns mono into stereo, mixes 5.1 and 7.1 down to stereo, and has separate left and right volumes with a sample to listen to.
- **Surround effect** makes two speakers sound wider. The shared middle, where speech is, stays as it was. It is an effect, not true surround.
- **Edit the sound** checks the whole video and shows its spectrum, removes steady noise and hum, reduces room echo, has six tone sliders, and can cut a chosen frequency range. It names what it finds in plain words and can copy a text report of the measurements. All changes can be heard before converting.
- Reads AAC, MP3, Dolby Digital (AC-3, E-AC-3), DTS, FLAC and Opus sound.

It does not copy subtitles, and can't convert Dolby TrueHD sound, Xvid/DivX pictures or copy-protected files.

## Where things are

The files at the top are the finished site, served by GitHub Pages from the `main` branch, folder `/ (root)`. The code they are built from is in `source/`.

## Change it

    cd source
    npm install
    npm run build                         # rebuilds the site files in the folder above
    mkdir samples out
    sh test/make-samples.sh samples       # needs ffmpeg
    node test/surround.js
    sh test/make-speech.sh samples        # needs ffmpeg with flite
    node test/clean.js samples
    node test/reports.js samples
    node test/speed.js
    node test/run.js samples out
    node test/page.js samples out
    node test/wasm-only.js samples out
    node test/sync-and-big.js samples sync

## Licenses

It uses Mediabunny (MPL 2.0) and FFmpeg sound codecs (LGPL 2.1 or later), unchanged. See `licenses.html`.

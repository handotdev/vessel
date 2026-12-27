# Vessel launch film

[**Download the full project**](https://github.com/handotdev/vessel/releases/download/launch-video-v1/Vessel-Launch-Project.zip) · [Watch or download the square film](https://github.com/handotdev/vessel/releases/download/launch-video-v1/Vessel-Square.mp4) · [All formats](https://github.com/handotdev/vessel/releases/tag/launch-video-v1)

<a href="https://github.com/handotdev/vessel/releases/download/launch-video-v1/Vessel-Square.mp4"><img alt="Introducing Vessel, framed by the grooves of a red record" src="edit/Cover.jpg" width="340"></a>

*Blue Hour* follows a record from the turntable to a running React app. The 38-second film loops back to the first frame. Its 120 BPM soundtrack leaves room for six taps on the record.

| Download | Picture | Frame rate |
| --- | --- | --- |
| [Square MP4](https://github.com/handotdev/vessel/releases/download/launch-video-v1/Vessel-Square.mp4) | 1080 × 1080 | 30 fps |
| [Landscape MP4](https://github.com/handotdev/vessel/releases/download/launch-video-v1/Vessel-Landscape.mp4) | 1920 × 1080 | 60 fps |
| [Vertical MP4](https://github.com/handotdev/vessel/releases/download/launch-video-v1/Vessel-Vertical.mp4) | 1080 × 1920 | 60 fps |

Each format has its own framing. The **project ZIP** contains the square film, a scene list, two stereo mixes, original sound recordings, artwork, fonts, the record shop and the renderer for all three formats. The MP4s and WAVs live in the release so you can clone Vessel without downloading them.

## Make a cut in your editor

1. Unzip the project and import `edit/Vessel-Square.mp4` into a 1080 × 1080 timeline at **30 fps**.
2. To start with 11 separate scenes, import [Vessel.edl](edit/Vessel.edl) as a CMX 3600 timeline at 30 fps, non-drop frame. Relink the clips to that MP4 if prompted. The [shot list](TIMELINE.md) gives the same cuts by frame.
3. The EDL contains picture only. Place `edit/Mix.wav` at frame zero for one continuous soundtrack. If you imported the MP4 with its own audio, mute that track first.

**Adding a voiceover?** Open [edit/Rehearse.html](edit/Rehearse.html) locally from the unzipped project. Pick **For narration**, play a line, edit the script and download your changes as text or SRT. Use `edit/Under-narration.wav` in place of the full mix. Both mixes are 48 kHz stereo. The [script](edit/Script.txt) and [timed lines](edit/Narration.srt) are optional. The film has no recorded voice.

## Change the animation

The native renderer uses Apple silicon, macOS and the Xcode Command Line Tools. Run the commands below in this folder. In a Vessel checkout, start with `cd tools/launch-video`.

Try a small change first. In [src/ship.hpp](src/ship.hpp), edit the two strings `first` and `link` in `struct Chat`. The following command renders three JPEGs of the agent prompt. Still frames work directly from a clone, without the media download.

```sh
bash render.sh square 1020 1065 1080
```

For movies, work in the extracted project or copy the WAVs from its `edit/` and `media/` folders into the matching folders in your checkout. Run one of these commands.

```sh
bash render.sh square
bash render.sh wide
bash render.sh tall
bash render.sh all
```

Each run prints a fresh folder under `out/`. The `all` option also creates `Compare.html` for synchronized playback and `Rehearse.html` with a format selector. The renderer checks frame timing and audio after encoding.

## Explore the source

- The [timeline](TIMELINE.md) maps the engraving, lettering, race, meter, sleeve and closing loop to their animation files. It also covers rebuilding the soundtrack.
- [Runout Records](runout-records/README.md) is the working shop shown in the executable scene. It builds separately from the film.
- The [benchmark notes](benchmarks.md) identify the historical alpha.15 measurements shown on screen. Check the current results before using those figures for another version.

This cut builds on [James Baduor’s original launch project](https://github.com/handotdev/vessel/pull/10). See the [Vessel license](https://github.com/handotdev/vessel/blob/main/LICENSE). Keep the [Sora](media/type/sora-LICENSE.txt) and [Paper Mono](media/type/paper-mono-LICENSE.txt) notices with their fonts.

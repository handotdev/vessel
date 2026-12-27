# Blue Hour edit map

[Back to the film](README.md) · [Square EDL](edit/Vessel.edl) · [Script](edit/Script.txt)

[film.cpp](src/film.cpp) sets the clock. Frame zero starts playback. Both endpoints below are inclusive. The EDL ends each event at the first frame of the next one. Several movements cross those boundaries.

| Shot | Square at 30 fps | Wide and tall at 60 fps | Where to edit |
| --- | ---: | ---: | --- |
| Cue the record | 0-59 | 0-119 | The spindle catches the disc and the arm swings in. [Loading](src/loading.hpp) |
| Needle drop | 60-89 | 120-179 | A lit bevel and inner shadow cut the mark into the tonearm. [Stylus](src/stylus.hpp), [engraving](src/engraving.hpp) |
| Reveal | 90-284 | 180-569 | Grooves frame the wordmark, turn into React orbits and meet the Blood drop. [Reveal](src/take.hpp), [lettering](src/glyphs.js) |
| Response time | 285-434 | 570-869 | The waveform becomes a timing rule. Two clocks replay the catalog measurements at 100× slow motion. [Race](src/race.hpp) |
| Results | 435-494 | 870-989 | The clocks land in the first row of the table. [Results](src/delivery.hpp) |
| Save Blue Hour | 495-644 | 990-1289 | The form submits. Its checkmark becomes the record label. [Save](src/delivery.hpp), [record](src/meter.hpp) |
| Hydrate the meter | 645-794 | 1290-1589 | Six taps send pulses through the grooves. [Meter](src/meter.hpp), [pulses](src/features.hpp) |
| Build | 795-869 | 1590-1739 | The app and runtime slide into the sleeve. [Sleeve](src/ship.hpp), [assembly](src/release.hpp) |
| Run | 870-974 | 1740-1949 | The sleeve reveals the shop served by the executable. [Run](src/release.hpp), [shop capture](media/runout.png) |
| Agent prompt | 975-1101 | 1950-2203 | The favicon joins the wordmark as the prompt fills. [Typing](src/ship.hpp) |
| Loop | 1102-1139 | 2204-2279 | The mark lands on the next record. The camera continues through frame zero. [Camera](src/film.cpp), [record](src/loading.hpp) |

## Inspect a shot

Run these from the project folder on an Apple silicon Mac. The numbers select individual frames. Each command writes JPEGs into its own folder under `out/`.

```sh
bash render.sh square 54 72 90 97
bash render.sh square 705 720 735 750 765 780
bash render.sh wide 118 120 147 161 180
bash render.sh tall 2203 2204 2279 0 1
```

The arm uses a short exposure so the carved V stays sharp as the disc spins. The opening and closing shots share one camera move. Check the final and first frames together after adjusting either shot.

The [artwork folder](media/artwork/) contains the original vectors. The renderer reads the V from [favicon.svg](media/artwork/favicon.svg) and the wordmark from [glyphs.js](src/glyphs.js). It loads the covers from [sleeve.png](media/sleeve.png), [after-rain.png](media/after-rain.png) and [melt-index.png](media/melt-index.png). Replace the corresponding PNG when you edit a sleeve. To change the browser scene, update the [shop](runout-records/README.md) and replace [runout.png](media/runout.png) with a new capture.

## Rebuild the soundtrack

The [mixer](src/needle_mix.py) cuts the original music in `media/side-a.wav` and layers effects from `media/foley.wav` and `media/room.wav`. [mix.py](src/mix.py) contains the shared audio processing. The full project ZIP includes all three recordings.

The downbeat lands at 3 seconds. The optional read starts at 3.53. Leave the six taps from 23.50 through 26.00 clear. The Return key lands at 27.29, 30.49 and 35.82 seconds. The mechanical sound crosses the loop boundary.

To remix, use Python 3 with NumPy. These commands write new files under `out/` and keep the supplied masters intact.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install numpy
mkdir -p out
.venv/bin/python -B src/needle_mix.py out/full.wav
.venv/bin/python -B src/needle_mix.py out/under.wav --under
MIX=out/full.wav UNDER=out/under.wav bash render.sh all
```

For your own soundtrack, use a 38-second stereo WAV at 48 kHz. The renderer reads `MIX` for the film and `UNDER` for the optional rehearsal track. To render one film with a custom mix, run `MIX=out/full.wav bash render.sh square`.

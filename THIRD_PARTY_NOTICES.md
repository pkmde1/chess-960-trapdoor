# Third-Party Notices

This project is licensed under the GNU General Public License v3.0 or later (`LICENSE`).
It builds on the following open-source libraries, assets, and test references:

1. **chessops** (`https://github.com/niklasf/chessops`)
   - License: GNU General Public License v3.0 or later (GPL-3.0-or-later)
   - Author: Niklas Fiekas and contributors

2. **chessground** (`https://github.com/lichess-org/chessground`)
   - License: GNU General Public License v3.0 or later (GPL-3.0-or-later)
   - Authors: Thibault Duplessis, Lichess contributors

3. **nostr-tools** (`https://github.com/nbd-wtf/nostr-tools`)
   - License: The Unlicense (Public Domain)
   - Authors: fiatjaf and contributors

4. **Neo-Staunton SVG piece set and favicon** (`src/assets/pieces/neo/`, `public/favicon.svg`)
   - License: GNU General Public License v3.0 or later (original project vector artwork)
   - Centered `viewBox="0 0 100 100"` two-tone flat Staunton silhouettes.

5. **cburnett SVG piece set** (bundled via `chessground/assets/chessground.cburnett.css`)
   - License: GPL-2.0-or-later / CC BY-SA 3.0
   - Author: Colin M.L. Burnett

6. **Trap Door Chess reference rules oracle and test cases** (`tests/oracle/`, from `https://github.com/IchNukeDichWeg/trapdoor-chess`)
   - License: MIT License
   - Used for automated differential verification of Chess.com Trap Door Chess rules parity.

7. **Display and UI webfonts** (`src/assets/fonts/`: `Fixture`, `Alternate Gothic ATF Book`, `Alternate Gothic Cond ATF Demi`)
   - License: Personal non-commercial use only (excluded from the GPL-3.0 grant in `LICENSE`).
   - Not licensed for commercial redistribution or reuse outside the repository author's personal use.

8. **Sound pack source samples and DSP** (`public/sounds/{vanilla,funk,acid}/*.wav`)
   - **Versilian Community Sample Library (`sgossner/VCSL`)**: CC0 1.0 Universal (Public Domain). Source for woodblock, claves, muted bongo/bass drum, marimba, acoustic snare/rim/hi-hat, and staccato Saxello samples.
   - **Versilian Studios Chamber Orchestra 2 CE (`sgossner/VSCO-2-CE`)**: CC0 1.0 Universal (Public Domain). Source for staccato Trumpet and Tenor Trombone samples.
   - **Black and Blue Basses (`sfzinstruments/karoryfer.black-and-blue-basses`, Karoryfer Samples)**: CC0 1.0 Universal (Public Domain). Source for electric bass staccato, bright pluck, and muted ghost-note samples.
   - **uzu-drumkit (`tidalcycles/uzu-drumkit`, `mot4i` and `Switch Angel`)**: The Unlicense (Public Domain). Source for electronic house/breakbeat kick, snare, clap, hi-hat, and rim percussion samples.
   - **Open303 `rosic::TeeBeeFilter` (`RobinSchmidt/Open303`, Copyright 2009 Robin Schmidt)**: MIT License. Coupled 4-pole TB-303 diode-ladder filter math used to render the Acid House synth cues.

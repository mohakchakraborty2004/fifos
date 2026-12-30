# FIFOS credits

The FIFOS project supplies the fictional clubs, kits, player identities and
seeded squad data in `roster/`. The v1 edition contains eight squads of
23 players. The game reads these modules directly. Keep the entire folder
together, including the fixed seed in `squad.mjs`.

FIFOS generates badges, kits and menu artwork (`identity/`, `lobby/`),
player animation (`motion/`) and the panelled ball (`ball/`) in code.
The Harbour stadium, crowd and flexible goal nets are in `stadium/`.
The pitch, grass, contact shadows and floodlit environment are in
`pitch/` and `lighting/`. The [broadcast effects](../camera/film.md)
use local shaders in `camera/`. Sound effects use synthesized Web Audio
(`sound/`). No reference footage, recorded soundtrack or real team assets
are required.

## Player geometry

The realism build uses the CC0 1.0 core mesh and targets from MakeHuman
1.3.0, revision `1f508f6083b2f823dab15de924b3bde72e08d77c`. Credit goes
to the MakeHuman team, original artist Manuel Bastioni and the rights
holders named in the source files.

The FIFOS team processed `base.obj` and five targets offline with MakeHuman's
`wavefront` and `algos3d`. The resulting adult head, neck, arm, hand and
leg regions are embedded at two detail levels in `athlete/anatomy.mjs`.
See the [source notices and regeneration steps](../athlete/MAKEHUMAN.md).
FIFOS generates body and kit surfaces locally in `athlete/surface.mjs`
and `identity/surface.mjs`. Playing requires no MakeHuman installation,
add-ons or additional asset downloads.

## Dependencies

The lockfile pins the runtime dependencies below. npm installs these
packages separately. Playwright and its test tools are development-only
(Apache-2.0, see the installed packages' LICENSE and NOTICE files).
The notices below apply to the named packages only.

## Three.js 0.180.0

The MIT License

Copyright © 2010-2025 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## ws 8.23.4

Copyright (c) 2011 Einar Otto Stangvik <einaros@gmail.com>
Copyright (c) 2013 Arnout Kazemier and contributors
Copyright (c) 2016 Luigi Pinca and contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

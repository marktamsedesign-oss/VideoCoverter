#!/bin/sh
# Computer speech for the noise and echo tests: two voices, with pauses. Needs ffmpeg with flite.
set -e
T="The old ferry left the harbor just after sunrise. Nobody on board had seen the island before. We waited near the engine room, and talked about the weather. Then the captain called us to the front deck. Look over there, she said. That is the lighthouse my father built."
ffmpeg -v error -y -f lavfi -i "flite=voice=slt:text='$T'" -ar 48000 -ac 1 -af "apad=pad_dur=1" -c:a pcm_f32le -f f32le "$1/voice1.f32"
ffmpeg -v error -y -f lavfi -i "flite=voice=rms:text='$T'" -ar 48000 -ac 1 -af "apad=pad_dur=1" -c:a pcm_f32le -f f32le "$1/voice2.f32"

#!/bin/sh
# Makes small sample MKVs in $1. Left = 440 Hz, right = 880 Hz where there are two sides.
set -e
cd "$1"
F="ffmpeg -v error -y"
V="-f lavfi -i testsrc2=size=640x360:rate=25:duration=6"
L="sine=frequency=440:duration=6:sample_rate=48000"
R="sine=frequency=880:duration=6:sample_rate=48000"
X264="-c:v libx264 -pix_fmt yuv420p -bf 2"
X265="-c:v libx265 -x265-params log-level=error"
ST="-filter_complex [1][2]join=inputs=2:channel_layout=stereo[a] -map 0:v -map [a]"
# 5.1: 440 left, 880 right, 1320 centre (speech), silence elsewhere
S51="-filter_complex anullsrc=r=48000:cl=mono:d=6,asplit=3[z1][z2][z3];[1][2][3][z1][z2][z3]join=inputs=6:channel_layout=5.1:map=0.0-FL|1.0-FR|2.0-FC|3.0-LFE|4.0-BL|5.0-BR[a] -map 0:v -map [a]"
S71="-filter_complex anullsrc=r=48000:cl=mono:d=6,asplit=5[z1][z2][z3][z4][z5];[1][2][3][z1][z2][z3][z4][z5]join=inputs=8:channel_layout=7.1:map=0.0-FL|1.0-FR|2.0-FC|3.0-LFE|4.0-BL|5.0-BR|6.0-SL|7.0-SR[a] -map 0:v -map [a]"
C="sine=frequency=1320:duration=6:sample_rate=48000"
printf '1\n00:00:01,000 --> 00:00:03,000\nHello\n' > sub.srt

$F $V -f lavfi -i $L $X264 -c:a aac -ac 1 h264_aac_mono.mkv
$F $V -f lavfi -i $L -f lavfi -i $R $ST $X264 -c:a aac h264_aac_stereo.mkv
$F $V -f lavfi -i $L -f lavfi -i $R -f lavfi -i $C $S51 $X265 -c:a ac3 h265_ac3_51.mkv
$F $V -f lavfi -i $L -f lavfi -i $R -f lavfi -i $C $S51 $X265 -c:a eac3 h265_eac3_51.mkv
$F $V -f lavfi -i $L -f lavfi -i $R -f lavfi -i $C $S51 $X264 -c:a dca -strict -2 h264_dts_51.mkv
$F $V -f lavfi -i $L -f lavfi -i $R -f lavfi -i $C $S71 $X264 -c:a flac h264_flac_71.mkv
$F $V -f lavfi -i $L -f lavfi -i $R $ST $X265 -pix_fmt yuv420p10le -c:a libopus h265_10bit_opus.mkv
$F $V -f lavfi -i $L -f lavfi -i $R $ST -c:v libvpx-vp9 -b:v 500k -c:a libvorbis vp9_vorbis.mkv
$F $V -f lavfi -i $L -f lavfi -i $R $ST -c:v mpeg4 -c:a libmp3lame xvid_mp3.mkv
$F $V -f lavfi -i $L -f lavfi -i $R -i sub.srt -map 0:v -map 1:a -map 2:a -map 3:s $X264 -c:a aac -c:s srt \
  -metadata:s:a:0 language=jpn -metadata:s:a:1 language=eng -metadata:s:s:0 language=eng h264_two_audio_subs.mkv
$F $V -f lavfi -i $L $X264 -c:a truehd -strict -2 -ac 2 h264_truehd.mkv
$F $V $X264 h264_no_sound.mkv
$F -f lavfi -i testsrc2=size=2560x1440:rate=25:duration=2 -f lavfi -i sine=duration=2 $X264 -c:a aac h264_1440p.mkv

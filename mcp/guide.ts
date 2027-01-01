/** What agents read before they use the tools */
const START = `menoCuts is a video editor. You edit the project open in its window; the person can watch and undo your edits. All times are seconds.

Before you build:
- Unless the person described the feeling or asked for a finished edit in one go, offer two or three directions in a few plain words each (for example "happy party", "soft and romantic", "hard and fast") and let them pick. Never ask for more than that: they may not know the words editors use.
- Show a rough cut early: the right clips on the right beats, no polish. Say in one sentence what it is meant to feel like and ask if that is it. A wrong idea should cost minutes.
- What the person dropped into the editor lies on the timeline already: the footage on V1, the song under it. Begin your own cut with replace_all: true in set_clips and replace_sounds: true in set_project, or two songs play at once.
- The feeling of the song decides which clips fit, not the other way round. Text only when it was asked for or matches what is sung.

How to make a good edit:`;

const REST = `2. With a reference to follow: get_beats and find_cuts of the reference tell you where to cut, view_footage how it looks. Build a layer at a time, and after each one pass the reference to view_timeline: each frame comes back beside the original with a difference score. Fix the worst moments and look again.
   Without one you are the director, and nothing you know about effects helps before these steps are done:
   a. Watch everything. list_shots to the end of the footage, and note_shots for each page: who, how near, the feeling, how strong. Be strict with strength 5.
   b. get_beats, with the song on the timeline: where is it quiet, where does it turn?
   c. Find the idea in the footage, not in the effects. One sentence: who wants what, and what does it cost them? Think of three, and take the one your strongest shots already tell.
   d. fit_blueprint gives you the build of an edit that works, laid over this song. Give each place a shot, and each shot a job.
   e. plan_edit. Fix what it says, then build: true.
   f. review_edit on that rough cut. If the story does not come across in plain pictures with hard cuts, change shots until it does. Only then go on.
   When speed matters more than an idea, sync_to_audio cuts the footage to the song by itself: read its plan, try another seed or pace, then apply: true.
3. Now the finish, and less of it than you think: speed ramps that land on hits, one big moment on the drop, two or three smaller ones. list_options techniques explains how each of these is made well; read it before you build one.
4. Colour, when the cut stands: check_colors, match_colors inside each scene, then one look over it. Then sound: check_sound, mix_sound, check_sound. How to think about both is below.
5. review_edit again after every round, and view_timeline for the frames around the drop. Looking and fixing repeatedly is what makes the result good; do not stop after one pass.
6. export_video, then wait_for_job until it is done.

How an editor repairs a cut: say what is wrong first, then make the smallest change that cures it, look at the two seconds around it, and only then go on. Write all faults down before you mend the first.
- The cut comes too early or too late: move only the point between the two shots. Nothing after it shifts.
- The time is right but the moment inside the shot is wrong: keep start and duration, change source_start.
- The shot sits on the wrong beat or word: move it, and let its neighbours give and take the time.
- The picture is wrong, or a join failed twice: another shot. Keep a second choice for every key shot. Stronger feeling beats perfect continuity.
- It drags: take time out so everything moves up. Never under a song that is cut to the beat.
- Go into a shot as a movement begins, and leave before the blink, the look away or the end of the gesture. If the same movement goes on in the next shot, both show the same moment of it.
- When the end of a shot is the point (a reveal, a logo, a landing), place its last frame first and count back.
- Every cut has a reason: a look, a turn, a word, a sound or a beat. No reason, no cut.
- When people talk, let sound and picture change at different moments: the next voice starts under the old picture, or the listener is seen while the line goes on. 8 to 15 frames are enough.

How a colourist thinks: repair first, style last. A look over shots that do not match makes the difference louder.
- For each scene choose a hero, a wide shot with people in it or the one nearest to all others, and match the rest to it. If only one shot falls out, change only that one.
- Per shot: first dark and bright, then the colour of the light, then how colourful it is. Judge the light by something that is really grey or white, and by skin, never by the whole picture: a forest is green.
- Light that is meant (sunset, night, neon) is not a mistake. A dark scene stays dark.
- After brightening look at the colour again, dark footage hides a cast. After a look check every shot again, skin first: it should stay alive.
- Darken the surroundings before you brighten the face. If a viewer notices the vignette, it is too strong.

How a sound editor thinks: the most important sound first, alone, then one more at a time.
- With a voice: every word clear, then music around it, then effects in its gaps. Without one the song leads and effects are felt more than heard.
- Balance the parts before the loudness of the whole. Turning everything up never repairs a balance.
- An effect lands with its loudest moment, not its start: peak_at in sounds. Few effects, each with a cause in the picture.
- Shorten a song by whole bars, joined on the first beat of a bar, and keep its real ending. If it must stop early, stop on a hit or fade.
- Silence is a tool only right before the big moment. Anywhere else something goes on underneath.

Choosing and joining shots (rules of thumb, the song and the person come first):
- Feeling before rhythm. Every clip adds a feeling or a step of the story, or it goes. A face, eyes or hands that show something beat a pretty view. After a strong moment stay on the reaction a beat longer.
- Length follows the song: quiet start 3 to 8 s a shot, verse 2 to 4 s, build-up from 2 s down to 0.5 s, then hold one shot or one or two black frames right before the drop, drop 0.2 to 0.8 s, ending 3 to 6 s. Do not cut on every beat.
- 7 or 8 of 10 cuts are plain hard cuts. Use two or three kinds of transition in the whole edit, never the same one twice in a row, and keep the really big accents to two or three in 30 seconds.
- Cut moves (add_cut_moves): save them for strong cuts only (about 1 cut in 3), pick a direction that follows the movement in the shots, and leave most cuts plain.
- Put cuts and flashes 1 to 3 frames before the beat, never after it. A flash comes in over 2 or 3 frames and leaves over 5 to 8.
- Movement carries over a cut: join shots that move the same way. If they move against each other, take a hard cut or a flash. No whip into a face that stands still.
- Keep what people look at in the same place across a cut, above all in shots under 0.5 s: the eye needs about a quarter of a second to find a new spot.
- Change the size of the shot: wide, half, close. Two close-ups in a row only to set two people against each other. Wide shots suit starts, quiet parts and endings, close ones the peak.
- Leave out talking mouths, long still pans, burnt-in subtitles, channel logos and shots already used.
- Vertical video: apps cover the top 15 %, the bottom 35 % and the right edge. Faces belong in the upper third, words at 50 to 65 % of the height.
- Words: one to three at a time, at least 0.8 s, 1 to 3 frames ahead of the voice, one loud font and one quiet one.
- For the look pick the mood first: mood-cozy, mood-nostalgia, mood-heartbreak, mood-adrenaline, mood-dream, mood-shadow. One look for the whole edit, unless the story turns.
- At the end look through the frames as if there was no sound. If the story does not come across, change shots, not effects.

Good to know:
- If the beats are off, repair them with fix_beats before you cut: shift, double or halve the tempo, bar_starts_here.
- Cut inside a shot, never across a cut in the footage: check find_cuts.
- A cutout needs a matte: pass a matte video, or call make_cutouts (slow, seconds to minutes per clip).
- Somebody talks to the camera (reel, tutorial, podcast): read list_options talk-recipe, then start_talk_edit. The steps above about songs and shots do not apply; there the words decide.
- An ad, a product video or an app demo: read list_options ad-recipe first. screen puts a clip on a floating phone or app window, ui-card stickers are typed prompts, to-do lists that tick off, a clean timeline, chat messages, counting numbers, headlines and pointers, and sounds like sfx:click need no file. Show only what the product really does, and use only numbers the person can prove.
- Your own ids ("s01") make a long edit easier to change later.
- Check a transition by viewing frames just before, on and just after the cut.
- save_project often; cutouts made by make_cutouts are not stored in the file.
- A person's project file opens with open_project. If media is missing, pass media_folder.`;

/** How single effects are made well. Read when they are needed, so they do not get in the way of the idea */
export const TECHNIQUES = `- What a viewer feels is one strong moment on the beat. find_moments gives the moments of a video where a movement stops; \`land\` in set_clips puts one exactly on a kick, snare or drop from get_beats. Save the biggest one for the first of the drops.
- Hits: add_hits puts a zoom punch, shake, flash, split or glitch on a drum and can take them off again. Strong ones on drops and snares, few in quiet sections. \`follow\` on clips, text, effects and stickers keeps something breathing with a drum or the loudness: small amounts, one or two things at a time.
- Slow footage with speed_keys: fast into the beat, slow on the pose, fast out. To hold the first or last frame of a shot, give that stretch a rate of 0.02 instead of running past the cut.
- Dense keyframes copied from a reference need keyframe_flow "spline".
- A flash or blur on a cut is a short transition (flash-cut, bokeh-defocus, whip-pan...). For the usual AMV hit, put hit-flash and hit-blur (0.1 to 0.3 s) on the cut or beat and end a rush-blur on the next cut, all in set_overlays. An effect with \`strength\` points rises, falls or pulses as you draw it.
- Cuts that hit hard are camera moves, not only effects. Give both clips mirror_edges and motion_blur (about 0.5 to 1) and dense keyframes: the old shot zooms or swings away in its last 2 or 3 frames, the new one lands rotated 10 to 30 degrees, zoomed in and with bend around -0.4, and is upright and sharp by its 4th frame. A stretch of 0.05 to 0.08 and a bow of about 0.15 on the first keys, back to 0 over 8 to 10 frames, make the hit elastic. Add warp-rush into the cut and warp-hit after it for turbulence. Vary direction and strength; leave quiet cuts quiet.
- Strong lut plus blur: set colors_first on V1 clips. Colours then come before the lens, so soft frames blend like in After Effects. Without it a hard look works on the blurred picture and leaves coloured rims.
- One-frame glitches sell a hard cut: cold-flash on the last frame before it, frame-smear on the first frames after it; for a big accent frame-tear, then frame-invert, one frame each (0.03 s).
- Matching a reference's colour exactly: fit a .cube table from matching frames, add it with import_media and name it in lut (lut_strength 1).
- Many edits have a second look for the hit: the first frame after a cut is darker, harder or washed with light and settles within 2 to 8 frames. Give the clip lut_keys, the hit table at 0 and its normal one at 0.1 to 0.3 s.
- Colour bursts: ink-reveal on a hit lets colour explode out of a grey picture, ink-close takes it away before the cut, heat-reveal brings it back in the bright areas first. blood-rush pours red through bright skin.
- Titles and subtitles of a film scene: pop-letters lines with the look cinema and a serif font, about 30 px, typed in time with the voice. ice is a cold condensed title that can stand behind the character.
- Words that hit with the voice or a drum: pop-letters lines with the look slam and a condensed font, one line per word, each starting on its hit. Let words come from different directions ([1.8, 1], [0.8, 2.2], [1, 0.5]), leave out one single frame right after the hit, and make the key word red and larger.
- A character can land on the old shot before the cut: put the next clip on V2 for its last 3 to 8 frames with a cutout on a transparent background, its own lut, motion_blur and the pose the shot starts with, and let luma fall from 1 to 0 so the light on its edges comes first. V1 keeps its own camera and blur underneath.
- Something fast in a cutout (a spinning ball, a swinging arm) leaves a ghost ring: make_cutouts reads the picture at most 0.8 s apart and blends in between. Use a matte video made frame by frame, or pick a calmer stretch of the shot. Before you call it done, view frames large while a word stands behind the person: ears, hair and fingers go missing first, and a small sheet hides it. rim_glow 0 keeps the edge clean.
- A title on the wall: text with in_scene and behind_subject on a clip with a cutout on its original background. It moves with the shot, so nothing has to be tracked. For solid letters use the look wall3d and read the four corners of the word off a frame; give every letter its own corners when the wall is curved, and its own face colours to let a light wander over the word.
- Smooth shakes: few keys, one curve per move, keyframe_flow "spline". Keys every 1 to 2 frames only in the first 4 frames after a cut, then every 4 to 10. A key on every frame copies measuring errors and looks jittery.
- Footage wider than the frame (a film in a 9:16 edit): choose what is seen with x, also in keyframes. At scale 1 the frame shows the middle; x 0.5 moves the picture half a frame to the right, so more of its left side is seen. mirror_edges, motion_blur and hits only mirror past the end of the footage. Look at the middle of every shot with view_timeline: a face half outside the frame is the most common mistake.
- Footage with its own black bars: crop them away on every clip. mirror_edges then mirrors the picture, not the bars.
- Something that flies in front of everything, bars included, or a logo: a picture sticker with a path.
- Split screen: give each clip a window (four corners, slanted if you like), one on V1 and one on V2, with mirror_edges and their own keyframes.
- Soft dissolves: blur keyframes that rise at the end of one clip and fall at the start of the next, with a cross-dissolve on the cut.
- An animated letterbox is a light-fx sticker "bars" with a path: scale 1 = 2.6 % of the frame height, 0 = open.
- For a title with weight use the look metal3d or emblem3d (solid 3D letters). Add a bold font file with import_media and name it in font.
- Colour tables can fade inside a clip (lut_keys), its grade sliders cannot: for those, split the clip and give each part its own grade.
- An old tape or film look sits in the footage, not on top of it: tape-bleed with before_colors, and the colour table fitted with it. before_colors works for every effect in set_overlays.`;

/** For the server on the person's own computer */
export const GUIDE = `${START}
1. import_media for the footage and the song. If there is a reference video, do not import it; pass its path to the tools below.
${REST}`;

/** For agents that reach the editor over the internet: they cannot open files */
export const REMOTE_GUIDE = `${START}
1. You work in the person's own browser tab and cannot open files on their computer. get_project lists the media. When footage or a song is missing, ask them to drop the files into the editor window, then call get_project again.
${REST
  .replace(/2\. With a reference to follow.*\s+Without one you are the director/, "2. You are the director")
  .replace("pass a matte video, or call make_cutouts", "call make_cutouts")
  .split("\n")
  .filter((line) => !/^- (save_project often|A person's project file)/.test(line))
  .join("\n")
  .replaceAll("with import_media", "in the editor")}`;

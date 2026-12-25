/** How the product videos people stop for are built, taken from launch ads cut by cut. Agents read it with list_options "ad-recipe" */
export const AD_RECIPE = {
  first: "Use the strongest footage there is: faces, action, strong colours. A weak clip makes a weak ad, whatever happens around it. Ask the person for their best finished edit before looking for other footage",
  length: "30 to 45 s. 16:9 for a launch post, 9:16 for Reels, TikTok and Shorts",
  idea: "One picture carries the whole ad and changes in front of the viewer. Every step the AI does shows on that same picture: plain, cut, cut out, lit, finished. Never a row of slides, never a raw screen recording as the main thing",
  story: [
    "0 to 2.5 s: a burst of 6 to 8 shots, 0.2 to 0.45 s each, on the beat, the best face first. Break it up with one or two frames of frame-invert and white-on-black silhouettes (the matte video as a clip)",
    "2.5 to 5 s: the title over a slow hero shot. The character stands in front of the letters: cutout with overlays_behind, headline stickers with layer behind-subject beside the head, so the hair only touches the letters. Check that every letter can be read",
    "5 to 8 s: the song drops to a quiet part. The plain clip steps back and becomes a card on white (screen card, scale 1.05 to 0.62, ease snap). Under it a prompt types one short wish, then the click",
    "8 to 15 s: ui-card tasks above the card, ui-card timeline below it. At each tick the card changes: V1 the state before, V2 the state after with the same keys and show [0, 0] to [0, 1] with an edge colour. Dive into the timeline while the clips land (path scale 1 to 2.3), then pull back",
    "15 to 18 s: the card flies at the camera, black, one or two huge true numbers, a two word call, then 0.1 s of nothing",
    "The drop: the finished edit full screen, at least 3 s without anything on it, on the same second of the song it was cut to",
    "Then swap between full screen and one device every 1.5 to 3 s: before and after with a moving edge, a phone it flies into and out of again",
    "Last 4 to 6 s: logo and address over the calmest wide shot",
  ],
  layers: "To show the steps, export the same edit more than once: without looks and overlays, then with looks, then finished. All of them start on the same second, so they can lie over each other",
  music: "Take a song with a quiet part and a drop. Loud part for the hook, cut hard to the quiet part (sfx:vinyl-stop), let it run into its own drop. All cuts on get_beats",
  joints: "Nothing is simply cut from one scene to the next: the full picture shrinks into a card, a card grows into the full picture, a phone is flown into. Hard cuts belong inside the edit",
  size: "People watch on phones. Prompt scale 1.2 to 1.5, numbers 1.5 to 1.8, headlines at least 0.9. Nothing smaller than 20 px at 720p except credits",
  background: "White (#ffffff, #e9ecf3) for the work, near black for numbers, the footage's own colour behind a phone",
  sound: "The song at 0.9, effects at 0.15 to 0.5. sfx:riser ends on the drop, sfx:impact sits on it, sfx:pop on every new line, sfx:typing and sfx:click on the prompt, sfx:whoosh on every flight",
  honest: "Numbers come from the project (get_project counts shots, keys and letters). No invented reviews, users or results. Footage and music of others need permission or a licence before an ad runs; name them on the last picture",
  look: "After every pass view_timeline at the start, the middle and the end of each scene, and ask: can every word be read, does something cover a face, is the picture still for longer than a second, is there a frame nobody wanted",
  example: {
    set_clips: { clips: [
      { id: "before", media: "cuts", start: 12, duration: 1.7, source_start: 4, screen: { look: "card", backdrop: ["#ffffff", "#e9ecf3"], keys: [{ at: 0, y: 47, scale: 0.5, turn: -5 }, { at: 1.7, turn: 3, ease: "linear" }] } },
      { id: "after", media: "look", track: "V2", start: 12, duration: 1.7, source_start: 4, screen: { look: "card", edge: "#fe2f30", keys: [{ at: 0, y: 47, scale: 0.5, turn: -5, show: [0, 0] }, { at: 0.62, turn: -2.1, show: [0, 1], ease: "linear" }, { at: 1.7, turn: 3, ease: "linear" }] } },
    ] },
    set_overlays: { stickers: [
      { id: "ask", kind: "ui-card", start: 5.6, duration: 2.7, x: 50, y: 85, scale: 1.25, label: "Make this an AMV", ui: { look: "prompt", command: "@menoCuts", type: [0.25, 1.75], press: 2 } },
      { id: "todo", kind: "ui-card", start: 8.5, duration: 6.5, x: 50, y: 14.5, ui: { look: "tasks", lines: [{ text: "Listening to the song", at: 0.05, done: 1.3 }, { text: "Cutting 26 shots on the beat", at: 1.7, done: 3 }] } },
      { id: "line", kind: "ui-card", start: 8.5, duration: 6.5, media: "one-frame-per-clip.png", x: 50, y: 86, ui: { look: "timeline", theme: "light", cuts: [0, 0.3, 0.55, 1], land: [1.7, 3], play: [3.4, 6.5], layers: [{ text: "Cutouts", at: 3.5, color: "#12b5a6" }] } },
      { id: "num", kind: "ui-card", start: 15.3, duration: 1.2, y: 54, scale: 1.7, label: "KEYFRAMES", ui: { look: "counter", count: { from: 0, to: 492, start: 0, end: 0.7 } } },
    ] },
    set_project: { sounds: [{ media: "sfx:typing", start: 5.9, duration: 1.5, volume: 0.5 }, { media: "sfx:click", start: 7.6 }] },
  },
};

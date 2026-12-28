// The deck and its music on one page. Browsers only allow sound after a press, so one press starts both.
const DECK = '7z4og2imbj9smar';
const $ = (id) => document.getElementById(id);
const track = $('track');
const music = $('music');
const seek = $('seek');
const volume = $('volume');

const show = () => {
  music.textContent = track.paused ? 'Play music' : 'Pause music';
  music.setAttribute('aria-pressed', String(!track.paused));
};
const toggle = () => (track.paused ? track.play().catch(show) : track.pause());

if (DECK) $('deck').src = `https://gamma.app/embed/${DECK}`;
track.volume = volume.value / 100;
$('start').addEventListener('click', () => {
  $('start').hidden = true;
  $('deck').focus();
  track.play().catch(show);
});
music.addEventListener('click', toggle);
volume.addEventListener('input', () => { track.volume = volume.value / 100; });
seek.addEventListener('input', () => { if (track.duration) track.currentTime = (seek.value / 1000) * track.duration; });
track.addEventListener('timeupdate', () => { if (track.duration) seek.value = (track.currentTime / track.duration) * 1000; });
track.addEventListener('play', show);
track.addEventListener('pause', show);

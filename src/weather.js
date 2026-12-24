// Rain that comes and goes. No browser code: the game server keeps the weather
// for a room, and solo play keeps its own.
const CLEAR_SECONDS = [150, 330];
const RAIN_SECONDS = [60, 130];

const between = ([min, max], random) => min + random() * (max - min);

export function createWeather(random = Math.random) {
  return { raining: false, left: between(CLEAR_SECONDS, random) };
}

/** Moves the weather on; true when it has just started or stopped raining. */
export function stepWeather(weather, dt, random = Math.random) {
  weather.left -= dt;
  if (weather.left > 0) return false;
  setRain(weather, !weather.raining, random);
  return true;
}

export function setRain(weather, raining, random = Math.random) {
  weather.raining = raining;
  weather.left = between(raining ? RAIN_SECONDS : CLEAR_SECONDS, random);
}

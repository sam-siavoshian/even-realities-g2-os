import { type AppDefinition } from "../app-definition";
import { createSpotifyAppWindow, SPOTIFY_SURFACE_ID, SPOTIFY_WINDOW_ID } from "./spotify-app";

const spotifyApp: AppDefinition = {
  appId: "spotify",
  title: "Spotify",
  icon: "spotify",
  launch: (ctx) => ctx.launchInProcessApp(SPOTIFY_WINDOW_ID, SPOTIFY_SURFACE_ID, createSpotifyAppWindow),
};

export default spotifyApp;

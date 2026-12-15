import type { Adapter, AlertStatus, Severity } from "../types";
import { asObject, type JsonObject, makeAlert, optObject, slugPart, str } from "./util";

/**
 * Sonarr, Radarr, Lidarr, Readarr and Prowlarr "Webhook" connections.
 * All share the `eventType` / `instanceName` envelope.
 */
export const arr: Adapter = {
  type: "arr",
  parse(payload, ctx) {
    const body = asObject(payload);
    const eventType = str(body.eventType) ?? "Unknown";
    const app = detectApp(body);
    const instance = str(body.instanceName) ?? app;
    const instanceKey = slugPart(instance);
    const base = `arr:${ctx.source.slug}:${instanceKey}`;

    const series = optObject(body.series);
    const movie = optObject(body.movie);
    const artist = optObject(body.artist);
    const episodes = Array.isArray(body.episodes) ? body.episodes.map(optObject) : [];
    const albums = Array.isArray(body.albums) ? body.albums.map(optObject) : [];
    const subject = describeSubject(series, episodes, movie, artist, albums);
    const itemKey = itemFingerprint(series, episodes, movie, artist, albums, body);

    let status: AlertStatus = "info";
    let severity: Severity = "info";
    let title: string;
    let message = "";
    let fingerprint: string;

    switch (eventType) {
      case "Health":
      case "HealthRestored": {
        const level = (str(body.level) ?? "warning").toLowerCase();
        const checkType = str(body.type) ?? "health";
        status = eventType === "Health" ? "firing" : "resolved";
        severity = level === "error" ? "critical" : "warning";
        title = `${instance} health: ${status === "firing" ? "issue" : "restored"}`;
        message = str(body.message) ?? checkType;
        fingerprint = `${base}:health:${slugPart(checkType)}`;
        break;
      }
      case "Grab":
        title = `${instance} grabbed ${subject}`;
        message = releaseTitle(body);
        fingerprint = `${base}:grab:${str(body.downloadId) ?? itemKey}`;
        break;
      case "Download":
        title = `${instance} ${body.isUpgrade === true ? "upgraded" : "imported"} ${subject}`;
        message = fileName(body) ?? releaseTitle(body);
        fingerprint = `${base}:download:${itemKey}:${str(body.downloadId) ?? ""}`;
        break;
      case "ManualInteractionRequired":
        severity = "warning";
        title = `${instance} needs manual import: ${subject}`;
        message = releaseTitle(body);
        fingerprint = `${base}:manual:${str(body.downloadId) ?? itemKey}`;
        break;
      case "ApplicationUpdate":
        title = `${instance} updated to ${str(body.newVersion) ?? "a new version"}`;
        message = str(body.message) ?? "";
        fingerprint = `${base}:update:${str(body.newVersion) ?? ""}`;
        break;
      case "Test":
        title = `${instance} test notification`;
        message = "Webhook connection test";
        fingerprint = `${base}:test`;
        break;
      default:
        title = `${instance} ${splitWords(eventType)}${subject ? `: ${subject}` : ""}`;
        message = str(body.message) ?? "";
        fingerprint = `${base}:${slugPart(eventType)}:${itemKey}`;
    }

    return makeAlert("arr", ctx, payload, {
      fingerprint,
      status,
      severity,
      title,
      message,
      url: str(body.wikiUrl) ?? (str(body.applicationUrl) || undefined),
      tags: {
        app,
        instance,
        event: eventType,
        quality: str(optObject(body.release)?.quality),
      },
    });
  },
};

function detectApp(body: JsonObject): string {
  if (body.series) return "sonarr";
  if (body.movie) return "radarr";
  if (body.artist) return "lidarr";
  if (body.author || body.book) return "readarr";
  const name = (str(body.instanceName) ?? "").toLowerCase();
  for (const app of ["sonarr", "radarr", "lidarr", "readarr", "prowlarr"]) {
    if (name.includes(app)) return app;
  }
  return "arr";
}

function describeSubject(
  series: JsonObject | undefined,
  episodes: (JsonObject | undefined)[],
  movie: JsonObject | undefined,
  artist: JsonObject | undefined,
  albums: (JsonObject | undefined)[],
): string {
  if (series) {
    const name = str(series.title) ?? "Unknown series";
    const eps = episodes.filter((e): e is JsonObject => !!e);
    if (eps.length === 1 && eps[0]) {
      const e = eps[0];
      const code = `S${pad(e.seasonNumber)}E${pad(e.episodeNumber)}`;
      return `${name} ${code}${str(e.title) ? ` - ${str(e.title)}` : ""}`;
    }
    return eps.length > 1 ? `${name} (${eps.length} episodes)` : name;
  }
  if (movie) {
    const year = str(movie.year);
    return `${str(movie.title) ?? "Unknown movie"}${year ? ` (${year})` : ""}`;
  }
  if (artist) {
    const album = str(albums[0]?.title);
    return `${str(artist.name) ?? "Unknown artist"}${album ? ` - ${album}` : ""}`;
  }
  return "";
}

function itemFingerprint(
  series: JsonObject | undefined,
  episodes: (JsonObject | undefined)[],
  movie: JsonObject | undefined,
  artist: JsonObject | undefined,
  albums: (JsonObject | undefined)[],
  body: JsonObject,
): string {
  if (series) {
    const ids = episodes.map((e) => str(e?.id)).filter(Boolean);
    return `series-${str(series.id) ?? ""}${ids.length ? `-ep-${ids.join(".")}` : ""}`;
  }
  if (movie) return `movie-${str(movie.id) ?? ""}`;
  if (artist) {
    const ids = albums.map((a) => str(a?.id)).filter(Boolean);
    return `artist-${str(artist.id) ?? ""}${ids.length ? `-album-${ids.join(".")}` : ""}`;
  }
  return slugPart(str(body.message) ?? "event");
}

function releaseTitle(body: JsonObject): string {
  return str(optObject(body.release)?.releaseTitle) ?? "";
}

function fileName(body: JsonObject): string | undefined {
  const file = optObject(body.episodeFile) ?? optObject(body.movieFile);
  return str(file?.relativePath) ?? str(file?.sceneName);
}

function pad(value: unknown): string {
  return String(typeof value === "number" ? value : 0).padStart(2, "0");
}

function splitWords(value: string): string {
  return value.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

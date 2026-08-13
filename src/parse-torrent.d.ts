declare module "parse-torrent" {
  interface ParsedTorrent {
    infoHash: string;
    info?: unknown;
    length?: number;
    name?: string;
    announce?: string[];
  }
  export default function parseTorrent(
    torrentId: Uint8Array | string,
  ): Promise<ParsedTorrent>;
  export function toMagnetURI(torrent: ParsedTorrent): string;
}

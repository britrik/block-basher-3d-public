import brassUrl from './media/brass.mp3?url';
import capybara1Url from './media/capybara-1.mp3?url';
import capybara2Url from './media/capybara-2.mp3?url';
import dragon1Url from './media/dragon-1.mp3?url';
import dragon2Url from './media/dragon-2.mp3?url';
import fire1Url from './media/fire-1.mp3?url';
import fire2Url from './media/fire-2.mp3?url';
import funkUrl from './media/funk.mp3?url';
import highlifeUrl from './media/highlife.mp3?url';
import leopard1Url from './media/leopard-1.mp3?url';
import leopard2Url from './media/leopard-2.mp3?url';
import soarUrl from './media/soar.mp3?url';
import type { Ctx } from './engine';

export const MEDIA_URLS = {
  funk: funkUrl,
  soar: soarUrl,
  brass: brassUrl,
  highlife: highlifeUrl,
  capybara1: capybara1Url,
  capybara2: capybara2Url,
  leopard1: leopard1Url,
  leopard2: leopard2Url,
  dragon1: dragon1Url,
  dragon2: dragon2Url,
  fire1: fire1Url,
  fire2: fire2Url,
} as const;

export type MediaName = keyof typeof MEDIA_URLS;
export type MediaUrls = Readonly<Record<MediaName, string>>;
type State = 'idle' | 'fetching' | 'compressed' | 'decoding' | 'ready' | 'failed';

interface Entry {
  readonly url: string;
  state: State;
  bytes: ArrayBuffer | null;
  buffer: AudioBuffer | null;
  pending: Promise<AudioBuffer | null> | null;
}

export interface MediaSnapshot {
  state: State;
  compressedBytes: number;
  decoded: boolean;
}

export interface MediaBankOptions {
  urls?: Partial<Record<MediaName, string>>;
  buffers?: Partial<Record<MediaName, AudioBuffer>>;
  fetch?: typeof fetch;
  now?: () => number;
  yieldTask?: () => Promise<void>;
}

const MUSIC_ORDER: readonly MediaName[] = ['funk', 'soar', 'brass', 'highlife'];
const CLIP_ORDER: readonly MediaName[] = [
  'capybara1', 'capybara2', 'leopard1', 'leopard2', 'dragon1', 'dragon2', 'fire1', 'fire2',
];

/**
 * Compressed and decoded recorded audio owned by one AudioContext. Loading starts only after the
 * first audio unlock. Data URLs are read without fetch because the standalone file runs under a
 * sandbox policy that blocks fetching them.
 */
export class MediaBank {
  private readonly entries = new Map<MediaName, Entry>();
  private readonly fetcher: typeof fetch | null;
  private readonly clock: () => number;
  private readonly yieldTask: () => Promise<void>;
  private started = false;
  private sequence: Promise<void> | null = null;

  constructor(private readonly context: Ctx, options: MediaBankOptions = {}) {
    this.fetcher = options.fetch ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.clock = options.now ?? (() => (typeof performance === 'undefined' ? Date.now() : performance.now()));
    this.yieldTask = options.yieldTask ?? (() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    for (const name of Object.keys(MEDIA_URLS) as MediaName[]) {
      const buffer = options.buffers?.[name] ?? null;
      this.entries.set(name, {
        url: options.urls?.[name] ?? MEDIA_URLS[name],
        state: buffer ? 'ready' : 'idle',
        bytes: null,
        buffer,
        pending: null,
      });
    }
  }

  /** Starts the ordered, non-blocking load. Highlife remains compressed until Music asks for it. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.sequence = this.loadSequence();
  }

  /** Resolves after the initial music and short-clip loading queue has settled. Tests use this only. */
  async settled(): Promise<void> {
    await this.sequence;
  }

  get(name: MediaName): AudioBuffer | null {
    return this.entries.get(name)?.buffer ?? null;
  }

  state(name: MediaName): State {
    return this.entries.get(name)?.state ?? 'failed';
  }

  snapshot(name: MediaName): MediaSnapshot {
    const entry = this.entries.get(name);
    return entry
      ? { state: entry.state, compressedBytes: entry.bytes?.byteLength ?? 0, decoded: entry.buffer !== null }
      : { state: 'failed', compressedBytes: 0, decoded: false };
  }

  /** Decodes retained compressed bytes. The copy matters because decodeAudioData detaches its input. */
  decode(name: MediaName): Promise<AudioBuffer | null> {
    const entry = this.entries.get(name);
    if (!entry || entry.state === 'failed') return Promise.resolve(null);
    if (entry.buffer) return Promise.resolve(entry.buffer);
    if (entry.pending) {
      return entry.pending.then(result => result ?? (entry.state === 'compressed' ? this.decode(name) : null));
    }
    entry.pending = this.decodeEntry(entry).finally(() => { entry.pending = null; });
    return entry.pending;
  }

  /** Drops a large decoded loop while retaining its MP3 for a later redecode. */
  release(name: MediaName): void {
    const entry = this.entries.get(name);
    if (!entry?.buffer || !entry.bytes) return;
    entry.buffer = null;
    entry.state = 'compressed';
  }

  private async loadSequence(): Promise<void> {
    for (const name of MUSIC_ORDER) {
      // Highlife is the one large loop held compressed until funk has played twice.
      await this.load(name, name !== 'highlife');
    }
    for (const name of CLIP_ORDER) await this.load(name, true);
  }

  private async load(name: MediaName, decode: boolean): Promise<AudioBuffer | null> {
    const entry = this.entries.get(name);
    if (!entry || entry.state === 'failed') return null;
    if (entry.buffer) return entry.buffer;
    if (entry.pending) {
      const result = await entry.pending;
      return decode && !result ? this.decode(name) : result;
    }
    entry.pending = this.loadEntry(entry, decode).finally(() => { entry.pending = null; });
    return entry.pending;
  }

  private async loadEntry(entry: Entry, decode: boolean): Promise<AudioBuffer | null> {
    try {
      if (!entry.bytes) {
        entry.state = 'fetching';
        entry.bytes = entry.url.startsWith('data:')
          ? await this.dataBytes(entry.url)
          : await this.fetchBytes(entry.url);
        entry.state = 'compressed';
      }
      return decode ? await this.decodeEntry(entry) : null;
    } catch {
      entry.state = 'failed';
      entry.bytes = null;
      entry.buffer = null;
      return null;
    }
  }

  private async decodeEntry(entry: Entry): Promise<AudioBuffer | null> {
    if (entry.buffer) return entry.buffer;
    if (!entry.bytes || entry.state === 'failed') return null;
    try {
      entry.state = 'decoding';
      const input = entry.bytes.slice(0);
      const decoder = this.context.decodeAudioData as ((data: ArrayBuffer) => Promise<AudioBuffer>) | undefined;
      if (typeof decoder !== 'function') throw new Error('decodeAudioData unavailable');
      entry.buffer = await decoder.call(this.context, input);
      entry.state = 'ready';
      return entry.buffer;
    } catch {
      entry.state = 'failed';
      entry.buffer = null;
      return null;
    }
  }

  private async fetchBytes(url: string): Promise<ArrayBuffer> {
    if (!this.fetcher) throw new Error('fetch unavailable');
    const response = await this.fetcher(url);
    if (!response.ok) throw new Error(`audio ${response.status}`);
    return response.arrayBuffer();
  }

  /** Decodes base64 in small groups and yields before one task can occupy 8 ms. */
  private async dataBytes(url: string): Promise<ArrayBuffer> {
    const comma = url.indexOf(',');
    if (comma < 0) throw new Error('bad data URL');
    const metadata = url.slice(5, comma);
    const payload = url.slice(comma + 1);
    if (!/;base64(?:;|$)/i.test(metadata)) {
      const text = decodeURIComponent(payload);
      return new TextEncoder().encode(text).buffer;
    }

    const clean = payload;
    const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
    const out = new Uint8Array(Math.max(0, Math.floor(clean.length / 4) * 3 - padding));
    const chars = 8 * 1024; // Divisible by four, and comfortably below 8 ms on slow phones.
    let written = 0;
    let sliceStarted = this.clock();
    for (let offset = 0; offset < clean.length; offset += chars) {
      const binary = atob(clean.slice(offset, Math.min(clean.length, offset + chars)));
      for (let i = 0; i < binary.length; i += 1) out[written++] = binary.charCodeAt(i);
      if (this.clock() - sliceStarted >= 6 && offset + chars < clean.length) {
        await this.yieldTask();
        sliceStarted = this.clock();
      }
    }
    return out.buffer;
  }
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseVpc, readVpc } from '../src/index';

const BASE = 'https://example.com/data/vpc/tiles.vpc';
const BBOX = [-84.54, 38.06, -84.53, 38.07];

function feature(href: unknown, bbox: unknown = BBOX) {
  return { type: 'Feature', bbox, assets: { data: { href } } };
}

function collection(...features: unknown[]) {
  return { type: 'FeatureCollection', features };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseVpc', () => {
  it('resolves relative hrefs against the VPC URL and keeps absolute ones', () => {
    const { tiles } = parseVpc(
      collection(
        feature('./a.copc.laz'),
        feature('../las/b.copc.laz'),
        feature('https://other.example.com/ept/ept.json')
      ),
      `${BASE}?token=1`
    );

    expect(tiles.map((tile) => [tile.url, tile.type])).toEqual([
      ['https://example.com/data/vpc/a.copc.laz', 'copc'],
      ['https://example.com/data/las/b.copc.laz', 'copc'],
      ['https://other.example.com/ept/ept.json', 'ept'],
    ]);
  });

  it('reads the horizontal box from a six-number bbox', () => {
    const { tiles } = parseVpc(
      collection(feature('./a.copc.laz', [-84.54, 38.06, 903.39, -84.53, 38.07, 1000.77])),
      BASE
    );

    expect(tiles[0].bbox).toEqual(BBOX);
  });

  it('returns the box around all tiles', () => {
    const { bounds } = parseVpc(
      collection(
        feature('./a.copc.laz', [-85, 37, -84, 38]),
        feature('./b.copc.laz', [-84.5, 36, -83, 37.5])
      ),
      BASE
    );

    expect(bounds).toEqual([-85, 36, -83, 38]);
  });

  it('extends bounds past 180 for a tile that crosses the antimeridian', () => {
    const { bounds } = parseVpc(
      collection(feature('./a.copc.laz', [179, -17, -179, -16])),
      BASE
    );

    expect(bounds).toEqual([179, -17, 181, -16]);
  });

  it('leaves out unusable entries without failing the set', () => {
    const { tiles, skipped } = parseVpc(
      collection(
        feature('./good.copc.laz'),
        feature(undefined),
        null,
        feature('./plain.laz'),
        feature('s3://bucket/a.copc.laz'),
        feature('./no-bbox.copc.laz', null),
        feature('./short.copc.laz', [1, 2, 3]),
        feature('./projected.copc.laz', [5269361, 3915000, 5269999, 3915328]),
        feature('./upside-down.copc.laz', [-84.54, 38.07, -84.53, 38.06]),
        feature('./text.copc.laz', ['-84.54', '38.06', '-84.53', '38.07'])
      ),
      BASE
    );

    expect(tiles.map((tile) => tile.url)).toEqual([
      'https://example.com/data/vpc/good.copc.laz',
    ]);
    expect(skipped.map((entry) => entry.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('throws when no entry is usable, naming the first problem', () => {
    expect(() => parseVpc(collection(feature('./plain.laz')), BASE)).toThrow(
      'no usable tiles: Not a COPC or EPT source: ./plain.laz'
    );
    expect(() => parseVpc(collection(), BASE)).toThrow('no usable tiles');
  });

  it('throws on a document that is not a FeatureCollection', () => {
    for (const document of [null, [], {}, { type: 'Feature' }, { type: 'FeatureCollection' }]) {
      expect(() => parseVpc(document, BASE)).toThrow('FeatureCollection');
    }
  });
});

describe('readVpc', () => {
  const stubFetch = (body: unknown, init: { status?: number; url?: string } = {}) => {
    const status = init.status ?? 200;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: status < 400,
      status,
      url: init.url ?? '',
      json: async () => body,
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('fetches only the VPC file and passes the abort signal on', async () => {
    const fetchMock = stubFetch(collection(feature('./a.copc.laz')));
    const { signal } = new AbortController();

    const { tiles } = await readVpc(BASE, { signal });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(BASE, { signal });
    expect(tiles[0].url).toBe('https://example.com/data/vpc/a.copc.laz');
  });

  it('resolves hrefs against the redirected URL', async () => {
    stubFetch(collection(feature('./a.copc.laz')), {
      url: 'https://cdn.example.com/v2/tiles.vpc',
    });

    const { tiles } = await readVpc(BASE);

    expect(tiles[0].url).toBe('https://cdn.example.com/v2/a.copc.laz');
  });

  it('resolves a relative VPC URL against the page', async () => {
    stubFetch(collection(feature('./a.copc.laz')));

    const { tiles } = await readVpc('/data/tiles.vpc');

    expect(tiles[0].url).toBe(new URL('/data/a.copc.laz', window.location.href).href);
  });

  it('reports an HTTP error', async () => {
    stubFetch({}, { status: 404 });

    await expect(readVpc(BASE)).rejects.toThrow('HTTP 404');
  });

  it('reads a local file, which can only use absolute hrefs', async () => {
    const file = new File(
      [
        JSON.stringify(
          collection(feature('https://example.com/a.copc.laz'), feature('./b.copc.laz'))
        ),
      ],
      'tiles.vpc'
    );
    // jsdom's File has no text() method.
    file.text = async () =>
      new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsText(file);
      });

    const { tiles, skipped } = await readVpc(file);

    expect(tiles.map((tile) => tile.url)).toEqual(['https://example.com/a.copc.laz']);
    expect(skipped).toHaveLength(1);
  });

  it('reads a list of tiles without fetching', async () => {
    const fetchMock = stubFetch({});

    const { tiles, bounds } = await readVpc([
      { href: 'https://example.com/a.copc.laz?sig=abc', bbox: BBOX },
    ]);

    expect(tiles).toEqual([
      { url: 'https://example.com/a.copc.laz?sig=abc', type: 'copc', bbox: BBOX },
    ]);
    expect(bounds).toEqual(BBOX);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});


const feeds = {
    NRL: ['rugby league|NRL|State of Origin', 'rugby-league'],
    AFL: ['AFL|Australian rules|Aussie rules', 'australian-rules-football'],
    Cricket: ['cricket|Ashes|BBL', 'cricket'],
    'Rugby Union': ['rugby union|Wallabies|Super Rugby', 'rugby-union'],
    NBA: ['NBA|basketball', 'nba'],
    EPL: ['Premier League|EPL', 'premierleague'],
    'A-League & Socceroos': ['A-League|Socceroos', 'a-league'],
    'Champions League': ['Champions League', 'championsleague'],
    'Formula 1': ['Formula 1|Formula One|F1', 'formulaone'],
    Supercars: ['Supercars|Bathurst', 'motor-sport'],
    Tennis: ['tennis|ATP|WTA', 'tennis'],
    'UFC & MMA': ['UFC|MMA', 'ufc'],
    NBL: ['NBL|National Basketball League', 'basketball'],
    NFL: ['NFL|Super Bowl', 'nfl'],
    'Horse racing': ['horse racing|Melbourne Cup', 'horse-racing'],
    Boxing: ['boxing', 'boxing'],
    MotoGP: ['MotoGP', 'motogp'],
    Golf: ['golf|PGA', 'golf'],
    Surfing: ['surfing|World Surf League', 'surfing'],
    Cycling: ['cycling|Tour de France', 'cycling']
};

const espn = {
    NBA: 'basketball/nba',
    NFL: 'football/nfl',
    EPL: 'soccer/eng.1',
    'Champions League': 'soccer/uefa.champions',
    'A-League & Socceroos': 'soccer/aus.1',
    'Formula 1': 'racing/f1',
    'UFC & MMA': 'mma/ufc',
    Golf: 'golf/pga',
    Tennis: 'tennis/atp',
    NBL: 'basketball/nbl'
};

const decode = s => s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const type = t =>
    /controvers|referee|umpire|disallow|tribunal|offside|suspend/i.test(t)
        ? 'Controversies'
        : /upset|shock|stun/i.test(t)
        ? 'Upsets'
        : /\b(won|wins?|beat|defeat|victory|draw|loss)\b/i.test(t)
        ? 'Results'
        : 'Other news';

async function get(url) {
    const controller = new AbortController();

    const timer = setTimeout(
        () => controller.abort(), 6500
    );

    try {
        const response = await fetch(url, {
            signal: controller.signal,
            headers: {
                Accept: 'application/rss+xml, application/xml, application/json, */*',
                'User-Agent': 'Mozilla/5.0'
            }
        });

        if (!response.ok) {
            throw Error('HTTP ' + response.status);
        }

        return await response.text();

    } finally {
        clearTimeout(timer);
    }
}

function rss(xml, source, sport, filter) {
    return [
        ...xml.matchAll(
            /<item\b[^>]*>([\s\S]*?)<\/item>/gi
        )
    ].map(m => {

        const get = k => decode(
            m[1].match(
                new RegExp(
                    '<' + k +
                    '(?:\\s[^>]*)?>([\\s\\S]*?)</' +
                    k + '>',
                    'i'
                )
            )?.[1] || ''
        ).trim();

        const title = get('title');

        return {
            sport,
            title,
            source: get('source') || source,
            date: get('pubDate'),
            link: get('link'),
            type: type(title),
            description: get('description')
                .replace(/<[^>]*>/g, '')
        };

    }).filter(x =>
        x.title &&
        x.link.startsWith('https://') &&
        (
            !filter ||
            filter.test(x.title + ' ' + x.description)
        )
    );
}

export async function onRequestGet({
    request,
    waitUntil
}) {
    const sport = new URL(request.url)
        .searchParams.get('sport') || 'NRL';

    if (!Object.hasOwn(feeds, sport)) {
        return Response.json({
            items: [],
            error: 'Unknown sport'
        }, {status: 400});
    }

    const [terms, section] = feeds[sport];

    const filter = new RegExp(
        '\\b(?:' + terms + ')\\b', 'i'
    );

    const key = new Request(
        new URL(
            '/api/news-cache-v10?sport=' +
            encodeURIComponent(sport),
            request.url
        )
    );

    const cache = globalThis.caches?.default;
    let saved;

    try {
        saved = await cache?.match(key);

        if (saved) {
            const d = await saved.json();

            if (Date.now() - d.updated < 300000) {
                return Response.json(d);
            }

            saved = d;
        }
    } catch {}

    const sources = [
        [
            'Guardian Australia',
            async () => rss(
                await get(
                    'https://www.theguardian.com/au/sport/rss'
                ),
                'The Guardian',
                sport,
                filter
            )
        ],
        [
            'Guardian topic',
            async () => rss(
                await get(
                    'https://www.theguardian.com/sport/' +
                    section + '/rss'
                ),
                'The Guardian',
                sport,
                filter
            )
        ],
        [
            'ABC Sport',
            async () => rss(
                await get(
                    'https://www.abc.net.au/news/feed/2942460/rss.xml'
                ),
                'ABC News',
                sport,
                filter
            )
        ]
    ];

    if (espn[sport]) {
        sources.unshift([
            'ESPN',
            async () => JSON.parse(
                await get(
                    'https://site.api.espn.com/apis/site/v2/sports/' +
                    espn[sport] +
                    '/news?limit=20'
                )
            ).articles.map(x => ({
                sport,
                title: x.headline,
                source: 'ESPN',
                date: x.published,
                link: x.links?.web?.href,
                type: type(x.headline || ''),
                description: x.description || ''
            })).filter(x =>
                x.title &&
                x.link?.startsWith('https://')
            )
        ]);
    }

    const results = await Promise.allSettled(
        sources.map(async ([name, fn]) => ({
            name,
            items: await fn()
        }))
    );

    const items = [
        ...new Map(
            results.flatMap(r =>
                r.status === 'fulfilled'
                    ? r.value.items
                    : []
            ).map(x => [
                x.title.toLowerCase(), x
            ])
        ).values()
    ].sort((a, b) =>
        Date.parse(b.date) - Date.parse(a.date)
    ).slice(0, 35);

    const diagnostics = results.map((r, i) => ({
        source: sources[i][0],
        result: r.status === 'fulfilled'
            ? r.value.items.length
            : String(r.reason)
    }));

    if (!items.length) {

        if (saved?.items?.length) {
            return Response.json({
                ...saved,
                stale: true,
                diagnostics
            });
        }

        return Response.json({
            version: 10,
            sport,
            items: [],
            error: 'No provider returned matching headlines',
            diagnostics
        }, {status: 502});
    }

    const data = {
        version: 10,
        sport,
        items,
        updated: Date.now(),
        diagnostics
    };

    if (cache) {
        waitUntil(
            cache.put(
                key,
                Response.json(data, {
                    headers: {
                        'Cache-Control': 'public, max-age=86400'
                    }
                })
            ).catch(() => {})
        );
    }

    return Response.json(data, {
        headers: {
            'Cache-Control': 'no-store'
        }
    });
}

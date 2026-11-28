
export async function onRequestGet({ request }) {
    const s = new URL(request.url).searchParams.get('sport');

    const queries = {
        "NRL": "NRL OR State of Origin",
        "AFL": "AFL football",
        "Cricket": "Australian cricket OR Ashes OR BBL",
        "Rugby Union": "Wallabies OR Super Rugby",
        "NBA": "NBA basketball",
        "EPL": "English Premier League football",
        "A-League & Socceroos": "A-League OR Socceroos",
        "Champions League": "UEFA Champions League",
        "Formula 1": "Formula 1 racing",
        "Supercars": "Supercars OR Bathurst 1000",
        "Tennis": "tennis ATP OR Australian Open tennis",
        "UFC & MMA": "UFC OR MMA fighting",
        "NBL": "Australian NBL basketball",
        "NFL": "NFL American football",
        "Horse racing": "Australian horse racing",
        "Boxing": "boxing fight",
        "MotoGP": "MotoGP racing",
        "Golf": "PGA golf OR Australian golf",
        "Surfing": "World Surf League OR Australian surfing",
        "Cycling": "Tour de France OR professional cycling"
    };

    const url = 'https://news.google.com/rss/search?q='
        + encodeURIComponent((queries[s] || queries.NRL) + ' when:3d')
        + '&hl=en-AU&gl=AU&ceid=AU:en';

    try {
        const r = await fetch(url);

        if (!r.ok) throw Error();

        const xml = await r.text();

        const decode = x => x
            .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&apos;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>');

        const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)]
            .slice(0, 35)
            .map(m => {
                const get = k => decode(
                    m[1].match(
                        new RegExp(
                            '<' + k + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + k + '>'
                        )
                    )?.[1] || ''
                );

                let title = get('title');

                let type =
                    /controvers|referee|umpire|disallow|penalt|suspend|ban\b|review|tribunal|offside/i.test(title)
                        ? 'Controversies'
                        : /upset|shock|underdog|stun|unlikely/i.test(title)
                        ? 'Upsets'
                        : /win|beat|defeat|score|draw|victory|loss|lose|thrash/i.test(title)
                        ? 'Results'
                        : 'Other news';

                return {
                    title,
                    source: get('source'),
                    date: get('pubDate'),
                    link: get('link'),
                    type
                };
            })
            .filter(x => x.link.startsWith('https://'));

        return Response.json(
            { items },
            {
                headers: {
                    'Cache-Control': 'public, max-age=300'
                }
            }
        );

    } catch {
        return Response.json(
            { error: 'Feed unavailable' },
            { status: 502 }
        );
    }
}


const queries = {
    "NRL": "NRL OR State of Origin rugby league",
    "AFL": "AFL Australian football",
    "Cricket": "Australian cricket OR Ashes OR BBL",
    "Rugby Union": "Wallabies OR Super Rugby",
    "NBA": "NBA basketball",
    "EPL": "English Premier League football",
    "A-League & Socceroos": "A-League OR Socceroos",
    "Champions League": "UEFA Champions League",
    "Formula 1": "Formula 1 racing",
    "Supercars": "Supercars OR Bathurst 1000",
    "Tennis": "ATP OR WTA OR Australian Open tennis",
    "UFC & MMA": "UFC OR MMA fighting",
    "NBL": "Australian NBL basketball",
    "NFL": "NFL American football",
    "Horse racing": "Australian horse racing",
    "Boxing": "professional boxing",
    "MotoGP": "MotoGP racing",
    "Golf": "PGA golf OR Australian golf",
    "Surfing": "World Surf League",
    "Cycling": "professional cycling OR Tour de France"
};

function decode(text) {
    return text
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/&quot;/g, '"')
        .replace(/&apos;|&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function classify(title) {
    if (/controvers|referee|umpire|disallow|penalty|suspend|tribunal|offside|VAR decision/i.test(title))
        return "Controversies";

    if (/upset|shock|underdog|stun/i.test(title))
        return "Upsets";

    if (/\b(win|wins|won|beat|beats|defeat|score|draw|victory|loss|lose|thrash)\b/i.test(title))
        return "Results";

    return "Other news";
}

export async function onRequestGet({ request }) {
    const params = new URL(request.url).searchParams;
    const sport = params.get("sport") || "NRL";

    const query = queries[sport];

    if (!query) {
        return Response.json({
            items: [],
            error: "Unknown sport"
        }, { status: 400 });
    }

    const url =
        "https://news.google.com/rss/search?q=" +
        encodeURIComponent("(" + query + ") when:7d") +
        "&hl=en-AU&gl=AU&ceid=AU:en";

    try {
        const response = await fetch(url, {
            headers: {
                "User-Agent": "Mozilla/5.0",
                "Accept": "application/rss+xml, application/xml, text/xml, */*"
            },
            redirect: "follow",
            signal: AbortSignal.timeout(8500)
        });

        if (!response.ok) {
            throw new Error(
                "Google News HTTP " + response.status
            );
        }

        const xml = await response.text();

        const matches = [
            ...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)
        ];

        const seen = new Set();

        const items = matches.map(match => {
            const get = tag => {
                const pattern = new RegExp(
                    "<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">",
                    "i"
                );

                return decode(
                    match[1].match(pattern)?.[1] || ""
                ).trim();
            };

            const source = get("source");
            let title = get("title");

            if (source && title.endsWith(" - " + source)) {
                title = title.slice(0, -(source.length + 3));
            }

            return {
                sport,
                title,
                source,
                date: get("pubDate"),
                link: get("link"),
                type: classify(title)
            };

        }).filter(item => {
            if (!item.title || !item.link.startsWith("https://"))
                return false;

            const key = item.title.toLowerCase()
                .replace(/[^a-z0-9]/g, "");

            if (seen.has(key))
                return false;

            seen.add(key);
            return true;

        }).sort((a, b) =>
            new Date(b.date) - new Date(a.date)
        ).slice(0, 35);

        return Response.json({
            sport,
            articlesFound: items.length,
            items
        }, {
            headers: {
                "Cache-Control": "public, max-age=120",
                "Access-Control-Allow-Origin": "*"
            }
        });

    } catch (error) {
        return Response.json({
            sport,
            items: [],
            error: error.message
        }, {
            status: 502,
            headers: {
                "Cache-Control": "no-store"
            }
        });
    }
}

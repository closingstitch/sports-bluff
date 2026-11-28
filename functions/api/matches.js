
const paths = {
    NRL: ['rugby-league/3'],
    AFL: ['australian-football/afl'],
    NBA: ['basketball/nba'],
    NFL: ['football/nfl'],
    NBL: ['basketball/nbl'],
    EPL: ['soccer/eng.1'],
    'Champions League': ['soccer/uefa.champions'],
    'A-League & Socceroos': [
        'soccer/aus.1',
        'soccer/fifa.worldq.afc',
        'soccer/fifa.world'
    ],
    'Rugby Union': [
        'rugby/242041',
        'rugby/180659',
        'rugby/267979'
    ],
    Cricket: ['cricket']
};

const norm = s => String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

async function get(path) {
    const r = await fetch(
        'https://site.api.espn.com/apis/site/v2/sports/' + path,
        { signal: AbortSignal.timeout(6500) }
    );

    if (!r.ok) throw Error('HTTP ' + r.status);

    return r.json();
}

async function espnMatches(sport, teams) {
    if (!teams.length || !paths[sport]) return [];

    const year = new Date().getUTCFullYear();

    const leagues = await Promise.allSettled(
        paths[sport].map(async path => ({
            path,
            teams: (
                await get(path + '/teams?limit=200')
            ).sports.flatMap(s =>
                s.leagues.flatMap(l =>
                    l.teams.map(t => t.team)
                )
            )
        }))
    );

    return Promise.all(teams.map(async name => {

        const candidates = leagues.flatMap(l =>
            l.status === 'fulfilled'
                ? l.value.teams.filter(t =>
                    [
                        t.displayName,
                        t.shortDisplayName,
                        t.name,
                        t.nickname,
                        t.location,
                        t.abbreviation
                    ].some(n => norm(n) === norm(name))
                ).map(t => ({
                    path: l.value.path,
                    t
                }))
                : []
        );

        const schedules = await Promise.allSettled(
            candidates.slice(0, 3).flatMap(({path, t}) =>
                [year, year - 1, year + 1].map(async y => ({
                    path,
                    events: (
                        await get(
                            path + '/teams/' + t.id +
                            '/schedule?season=' + y
                        )
                    ).events || []
                }))
            )
        );

        const events = schedules.flatMap(r =>
            r.status === 'fulfilled'
                ? r.value.events.map(e => ({
                    ...e,
                    path: r.value.path
                }))
                : []
        );

        const unique = [
            ...new Map(events.map(e => [e.id, e])).values()
        ];

        const done = unique.filter(e =>
            (
                e.competitions?.[0]?.status?.type?.completed ||
                e.status?.type?.completed
            ) &&
            e.competitions[0].competitors?.every(
                c => c.score != null
            )
        ).sort((a, b) =>
            Date.parse(b.date) - Date.parse(a.date)
        );

        const future = unique.filter(e =>
            (
                e.competitions?.[0]?.status?.type?.state ||
                e.status?.type?.state
            ) === 'pre' &&
            Date.parse(e.date) > Date.now()
        ).sort((a, b) =>
            Date.parse(a.date) - Date.parse(b.date)
        );

        const pack = e => e ? {
            id: e.id,
            date: e.date,
            title: e.name,
            score: e.competitions[0].competitors.map(c => ({
                team: c.team.displayName,
                score: c.score?.displayValue ?? c.score,
                winner: c.winner
            })),
            link: e.links?.[0]?.href || 'https://www.espn.com/',
            path: e.path
        } : null;

        const last = pack(done[0]);
        const next = pack(future[0]);

        let details = null;

        if (last) {
            try {
                const d = await get(
                    last.path + '/summary?event=' + last.id
                );

                details = {
                    leaders: d.leaders,
                    plays: d.plays?.map(p => ({
                        text: p.text,
                        clock: p.clock?.displayValue
                    })).filter(p => p.text).slice(-80),
                    article: d.article ? {
                        headline: d.article.headline,
                        description: d.article.description,
                        story: d.article.story
                            ?.replace(/<[^>]*>/g, ' ')
                            ?.slice(0, 8000)
                    } : null
                };

            } catch {}
        }

        return {
            name,
            last,
            next,
            details,
            diagnostics: {
                candidates: candidates.map(c =>
                    c.path + ':' + c.t.id
                ),
                leagueErrors: leagues
                    .filter(x => x.status === 'rejected')
                    .map(x => String(x.reason)),
                scheduleErrors: schedules
                    .filter(x => x.status === 'rejected')
                    .map(x => String(x.reason)),
                events: unique.length
            }
        };
    }));
}

export async function onRequestGet({request}) {
    const q = new URL(request.url).searchParams;

    return Response.json({
        version: 15,
        fixtures: await matches(
            q.get('sport') || 'NRL',
            (q.get('teams') || 'Broncos')
                .split('|')
                .filter(Boolean)
        )
    });
}

export async function matches(sport, teams) {

    if (sport !== 'NRL') {
        return espnMatches(sport, teams);
    }

    const year = new Date().getUTCFullYear();
    const errors = [];
    const games = new Map();
    const cache = caches.default;

    async function round(y, r) {

        const url =
            `https://www.nrl.com/draw/data?competition=111&round=${r}&season=${y}`;

        const key = new Request(url);

        let response = await cache.match(key);

        if (!response) {
            response = await fetch(url, {
                signal: AbortSignal.timeout(8000)
            });

            if (!response.ok) {
                throw Error(
                    `Round ${r}, ${y}: HTTP ${response.status}`
                );
            }
        }

        const data = await response.clone().json();

        if (!Array.isArray(data.fixtures)) {
            throw Error(
                `Round ${r}, ${y}: missing fixtures`
            );
        }

        await cache.put(
            key,
            new Response(JSON.stringify(data), {
                headers: {
                    'Cache-Control': 'public,max-age=21600'
                }
            })
        ).catch(() => {});

        for (const f of data.fixtures) {

            const h = f.homeTeam;
            const a = f.awayTeam;
            const date = f.clock?.kickOffTimeLong;

            if (
                !h?.nickName ||
                !a?.nickName ||
                !Number.isFinite(Date.parse(date))
            ) continue;

            const link = new URL(
                f.matchCentreUrl || '/draw/',
                'https://www.nrl.com'
            ).href;

            const state = String(
                f.matchState || f.matchMode || ''
            ).toLowerCase();

            const final =
                /^(fulltime|full time|final|completed|finished|post|postmatch)$/
                .test(state.replace(/[-_]/g, ' '));

            const valid = x =>
                x !== null &&
                x !== undefined &&
                x !== '' &&
                Number.isFinite(Number(x));

            games.set(link + date, {
                id: link,
                date,
                title: h.nickName + ' v ' + a.nickName,
                score: [
                    {
                        team: h.nickName,
                        score: h.score
                    },
                    {
                        team: a.nickName,
                        score: a.score
                    }
                ],
                link,
                path: 'nrl',
                final:
                    final &&
                    valid(h.score) &&
                    valid(a.score),
                state
            });
        }
    }

    const rounds = Array.from(
        {length: 31},
        (_, i) => i + 1
    );

    for (let i = 0; i < rounds.length; i += 6) {

        const batch = await Promise.allSettled(
            rounds.slice(i, i + 6).map(r =>
                round(year, r)
            )
        );

        errors.push(
            ...batch
                .filter(x => x.status === 'rejected')
                .map(x => String(x.reason))
        );
    }

    return Promise.all(teams.map(async name => {

        const relevant = [...games.values()].filter(g =>
            g.score.some(t =>
                norm(t.team) === norm(name)
            )
        );

        const last = relevant.filter(g =>
            g.final &&
            Date.parse(g.date) < Date.now()
        ).sort((a, b) =>
            Date.parse(b.date) - Date.parse(a.date)
        )[0] || null;

        const next = relevant.filter(g =>
            !g.final &&
            Date.parse(g.date) > Date.now()
        ).sort((a, b) =>
            Date.parse(a.date) - Date.parse(b.date)
        )[0] || null;

        let details = null;

        if (last) {
            try {
                const res = await fetch(last.link, {
                    signal: AbortSignal.timeout(8000)
                });

                if (res.ok) {

                    const html = await res.text();

                    const paragraphs = [
                        ...html.matchAll(
                            /<p\b[^>]*>([\s\S]*?)<\/p>/gi
                        )
                    ].map(m =>
                        m[1]
                            .replace(/<[^>]*>/g, ' ')
                            .replace(/&amp;/g, '&')
                            .trim()
                    ).filter(t => t.length > 60);

                    details = {
                        article: {
                            story: paragraphs
                                .join('\n')
                                .slice(0, 12000)
                        },
                        source: last.link
                    };
                }

            } catch {}
        }

        if (!last) {
            const fallback = (
                await espnMatches(sport, [name])
            )[0];

            if (fallback?.last) return fallback;
        }

        return {
            name,
            last,
            next,
            details,
            diagnostics: {
                provider: 'NRL official draw',
                events: relevant.length,
                states: [
                    ...new Set(relevant.map(g => g.state))
                ],
                scheduleErrors: errors
            }
        };
    }));
}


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
        {
            signal: AbortSignal.timeout(6500),
            redirect: 'error'
        }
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

    let remaining = 24;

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

        const jobs = candidates.slice(0, 1)
            .flatMap(({path, t}) =>
                [year, year - 1, year + 1]
                    .map(y => ({path, t, y}))
            );

        const allowed = jobs.filter(() => {
            if (remaining <= 0) return false;
            remaining--;
            return true;
        });

        const schedules = await Promise.allSettled(
            allowed.map(async ({path, t, y}) => ({
                path,
                events: (
                    await get(
                        path + '/teams/' + t.id +
                        '/schedule?season=' + y
                    )
                ).events || []
            }))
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
            e.competitions?.[0]?.competitors?.every(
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

        if (last && remaining > 0) {

            remaining--;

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
                            ?.slice(0, 12000)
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
        version: 16,
        fixtures: await matches(
            q.get('sport') || 'NRL',
            (q.get('teams') || 'Broncos')
                .split('|')
                .filter(Boolean)
        )
    });
}

export async function matches(sport, teams) {

    if (!teams.length) return [];

    if (sport !== 'NRL') {
        return espnMatches(sport, teams);
    }

    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;

    const errors = [];
    const games = new Map();

    let requestCount = 0;
    const maxRequests = 20;

    async function round(y, r) {

        if (requestCount >= maxRequests) return;

        requestCount++;

        const url =
            `https://www.nrl.com/draw/data?competition=111&round=${r}&season=${y}`;

        const response = await fetch(url, {
            signal: AbortSignal.timeout(6000),
            redirect: 'error'
        });

        if (!response.ok) {
            throw Error(
                `Round ${r}, ${y}: HTTP ${response.status}`
            );
        }

        const data = await response.json();

        if (!Array.isArray(data.fixtures)) {
            throw Error(
                `Round ${r}, ${y}: missing fixtures`
            );
        }

        for (const f of data.fixtures) {

            const h = f.homeTeam;
            const a = f.awayTeam;

            const date =
                f.clock?.kickOffTimeLong ||
                f.kickOffTime ||
                f.kickOffTimeLong;

            const home =
                h?.nickName ||
                h?.nickname ||
                h?.name;

            const away =
                a?.nickName ||
                a?.nickname ||
                a?.name;

            if (
                !home ||
                !away ||
                !Number.isFinite(Date.parse(date))
            ) continue;

            const link = new URL(
                f.matchCentreUrl || '/draw/',
                'https://www.nrl.com'
            ).href;

            const state = String(
                f.matchState ||
                f.matchMode ||
                f.clock?.matchState ||
                ''
            ).toLowerCase();

            const cleanState = state
                .replace(/[^a-z]/g, '');

            const final = [
                'fulltime',
                'final',
                'completed',
                'finished',
                'post',
                'postmatch',
                'complete'
            ].includes(cleanState);

            const valid = x =>
                x !== null &&
                x !== undefined &&
                x !== '' &&
                Number.isFinite(Number(x));

            const homeScore = h.score;
            const awayScore = a.score;

            games.set(
                link + date + home + away,
                {
                    id: link,
                    date,
                    title: home + ' v ' + away,
                    score: [
                        {
                            team: home,
                            score: homeScore
                        },
                        {
                            team: away,
                            score: awayScore
                        }
                    ],
                    link,
                    path: 'nrl',
                    final:
                        final &&
                        valid(homeScore) &&
                        valid(awayScore),
                    state
                }
            );
        }
    }

    const aliases = {
        broncos: ['brisbanebroncos', 'broncos'],
        dolphins: ['dolphins', 'redcliffedolphins'],
        titans: ['goldcoasttitans', 'titans'],
        cowboys: ['northqueenslandcowboys', 'cowboys'],
        storm: ['melbournestorm', 'storm'],
        roosters: ['sydneyroosters', 'roosters'],
        warriors: ['newzealandwarriors', 'warriors'],
        panthers: ['penrithpanthers', 'panthers'],
        bulldogs: ['canterburybankstownbulldogs', 'bulldogs'],
        sharks: ['cronullasutherlandsharks', 'sharks'],
        raiders: ['canberraraiders', 'raiders'],
        knights: ['newcastleknights', 'knights'],
        eels: ['parramattaeels', 'eels'],
        rabbitohs: ['southsydneyrabbitohs', 'rabbitohs'],
        dragons: ['stgeorgeillawarradragons', 'dragons'],
        se aeagles: []
    };

    // Additional club aliases.
    aliases.seaeagles = [
        'manlywarringahseaeagles',
        'manlyseaeagles',
        'seaeagles'
    ];

    aliases.weststigers = [
        'weststigers',
        'tigers'
    ];

    function sameTeam(a, b) {

        const x = norm(a);
        const y = norm(b);

        if (x === y) return true;

        return Object.values(aliases).some(list =>
            list.includes(x) && list.includes(y)
        );
    }

    function relevantGames(name) {

        return [...games.values()].filter(g =>
            g.score.some(t => sameTeam(t.team, name))
        );
    }

    function hasLast(name) {

        return relevantGames(name).some(g =>
            g.final &&
            Date.parse(g.date) < Date.now()
        );
    }

    // Estimate the current round using the season calendar.
    // During the off-season, start with the finals.

    let startRound;

    if (month <= 2) {
        startRound = 31;
    } else if (month >= 10) {
        startRound = 31;
    } else {
        const seasonStart = Date.UTC(year, 2, 1);

        startRound = Math.min(
            31,
            Math.max(
                1,
                Math.floor(
                    (Date.now() - seasonStart) /
                    (7 * 86400000)
                ) + 2
            )
        );
    }

    const searchYear =
        month <= 2 ? year - 1 : year;

    const rounds = Array.from(
        {length: Math.min(startRound, 12)},
        (_, i) => startRound - i
    );

    // Search backwards in small batches.
    // Stop once all selected teams have a completed game.

    for (let i = 0; i < rounds.length; i += 3) {

        const batch = await Promise.allSettled(
            rounds.slice(i, i + 3).map(r =>
                round(searchYear, r)
            )
        );

        errors.push(
            ...batch
                .filter(x => x.status === 'rejected')
                .map(x => String(x.reason))
        );

        if (teams.every(hasLast)) break;
    }

    // Look for upcoming fixtures without fetching
    // the entire season.

    const upcomingRounds =
        month >= 10 || month <= 2
            ? [1, 2]
            : [startRound + 1, startRound + 2]
                .filter(r => r <= 31);

    const upcomingYear =
        month >= 10 ? year + 1 : year;

    const upcomingResults = await Promise.allSettled(
        upcomingRounds.map(r =>
            round(upcomingYear, r)
        )
    );

    errors.push(
        ...upcomingResults
            .filter(x => x.status === 'rejected')
            .map(x => String(x.reason))
    );

    return Promise.all(teams.map(async name => {

        const relevant = relevantGames(name);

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
        let detailError = null;

        if (
            last &&
            last.link !== 'https://www.nrl.com/draw/' &&
            requestCount < maxRequests
        ) {

            requestCount++;

            try {

                const res = await fetch(last.link, {
                    signal: AbortSignal.timeout(6000),
                    redirect: 'error'
                });

                if (!res.ok) {
                    throw Error('HTTP ' + res.status);
                }

                const html = await res.text();

                const paragraphs = [
                    ...html.matchAll(
                        /<p\b[^>]*>([\s\S]*?)<\/p>/gi
                    )
                ].map(m =>
                    m[1]
                        .replace(/<[^>]*>/g, ' ')
                        .replace(/&amp;/g, '&')
                        .replace(/&#39;/g, "'")
                        .replace(/&quot;/g, '"')
                        .replace(/\s+/g, ' ')
                        .trim()
                ).filter(t => t.length > 60);

                details = {
                    article: {
                        headline: last.title,
                        story: paragraphs
                            .join('\n')
                            .slice(0, 12000)
                    },
                    source: last.link
                };

            } catch (e) {
                detailError = String(e);
            }
        }

        return {
            name,
            last,
            next,
            details,
            diagnostics: {
                provider: 'NRL official draw',
                events: relevant.length,
                totalEvents: games.size,
                states: [
                    ...new Set(
                        relevant.map(g => g.state)
                    )
                ],
                roundsSearched: rounds,
                requestCount,
                maxRequests,
                detailError,
                scheduleErrors: errors
            }
        };
    }));
}

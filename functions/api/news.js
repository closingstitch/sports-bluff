
export async function onRequestGet() {
    const url =
        "https://news.google.com/rss/search?q=NRL&hl=en-AU&gl=AU&ceid=AU:en";

    try {
        const response = await fetch(url, {
            headers: {
                "User-Agent": "Mozilla/5.0",
                "Accept": "application/rss+xml, application/xml, text/xml, */*"
            },
            redirect: "follow"
        });

        const body = await response.text();

        return Response.json({
            backend: "Working",
            upstreamStatus: response.status,
            upstreamURL: response.url,
            contentType: response.headers.get("content-type"),
            responseLength: body.length,
            articlesFound: (
                body.match(/<item>/g) || []
            ).length,
            preview: body.slice(0, 1000)
        }, {
            headers: {
                "Cache-Control": "no-store"
            }
        });

    } catch (error) {
        return Response.json({
            backend: "Working",
            errorName: error.name,
            errorMessage: error.message
        }, {
            status: 502,
            headers: {
                "Cache-Control": "no-store"
            }
        });
    }
}

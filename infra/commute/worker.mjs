const stationNames = new Set([
    "압구정", "신사", "잠원", "고속터미널", "교대",
    "남부터미널", "양재", "매봉", "도곡", "대치"
]);
const refreshSeconds = 120;
const requestTimeout = 8000;
const routeIds = { "541": "100100574", "4435": "122000001" };
const pending = new Map();
const subwayDailyLimit = 960;
const dayMs = 24 * 60 * 60 * 1000;
const seoulOffsetMs = 9 * 60 * 60 * 1000;
const subwayOpeningMs = 6 * 60 * 60 * 1000;

async function getSubway(key) {
    // TOPIS documents this endpoint over HTTP. The visitor-facing route uses HTTPS.
    const url = new URL("http://swopenapi.seoul.go.kr/api/subway/");
    url.pathname += `${encodeURIComponent(key)}/json/realtimePosition/0/100/${encodeURIComponent("3호선")}`;
    const response = await fetch(url, {
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(requestTimeout)
    });
    if (!response.ok) throw new Error("Subway upstream unavailable");

    const data = await response.json();
    if (data.errorMessage?.code === "INFO-200") return [];
    if (data.errorMessage?.code !== "INFO-000" || !Array.isArray(data.realtimePositionList)) {
        throw new Error("Unexpected subway response");
    }

    return data.realtimePositionList
        .filter(train => stationNames.has(train.statnNm))
        .map(({ trainNo, statnNm, updnLine, trainSttus, statnTnm, recptnDt }) =>
            ({ trainNo, statnNm, updnLine, trainSttus, statnTnm, recptnDt }));
}

export class SubwayFeed {
    constructor(ctx, env) {
        this.storage = ctx.storage;
        this.key = env.SEOUL_SUBWAY_KEY;
    }

    async fetch() {
        // All regions use one object. Reserve a call before contacting Seoul,
        // and share the in-flight request with any concurrent visitors.
        this.pending ??= this.load().finally(() => { this.pending = undefined; });
        return Response.json(await this.pending);
    }

    async load() {
        const now = Date.now();
        const day = Math.floor((now + seoulOffsetMs) / dayMs);
        const opensAt = day * dayMs - seoulOffsetMs + subwayOpeningMs;
        const saved = await this.storage.get("feed");
        if (now < opensAt) {
            return {
                realtimePositionList: saved?.trains ?? [],
                scheduledPause: {
                    resetsAt: new Date(opensAt).toISOString(),
                    fetchedAt: saved?.fetchedAt ?? null
                }
            };
        }

        const count = saved?.day === day ? saved.count : 0;
        const limited = entry => ({
            realtimePositionList: entry?.trains ?? [],
            dailyLimit: {
                calls: subwayDailyLimit,
                resetsAt: new Date(opensAt + dayMs).toISOString(),
                fetchedAt: entry?.fetchedAt ?? null
            }
        });

        if (count >= subwayDailyLimit) return limited(saved);
        if (saved?.day === day && saved.retryAt > now) {
            return saved.failed ? null : { realtimePositionList: saved.trains };
        }

        const reserved = {
            day,
            count: count + 1,
            trains: saved?.trains ?? [],
            fetchedAt: saved?.fetchedAt ?? null,
            retryAt: now + 30_000,
            failed: true
        };
        await this.storage.put("feed", reserved);

        let trains;
        try {
            trains = await getSubway(this.key);
        } catch {
            return reserved.count === subwayDailyLimit ? limited(reserved) : null;
        }

        const fetchedAt = Date.now();
        const entry = {
            ...reserved,
            trains,
            fetchedAt,
            retryAt: fetchedAt + refreshSeconds * 1000,
            failed: false
        };
        await this.storage.put("feed", entry);
        return entry.count === subwayDailyLimit ? limited(entry) : { realtimePositionList: trains };
    }
}

async function getBusItems(key, routeId, operation) {
    const url = new URL(`http://ws.bus.go.kr/api/rest/${operation}`);
    url.search = new URLSearchParams({ serviceKey: key, busRouteId: routeId, resultType: "json" });
    const response = await fetch(url, {
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(requestTimeout)
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    const code = String(data?.msgHeader?.headerCd);
    if (code === "4") return [];
    if (code !== "0") return null;
    const items = data.msgBody?.itemList;
    return Array.isArray(items) ? items : items ? [items] : [];
}

async function cachedJson(url, lifetime, load) {
    const cache = caches.default;
    const cacheKey = new Request(url);
    const cached = await cache.match(cacheKey);
    if (cached) return cached.json();
    if (!pending.has(url)) {
        pending.set(url, (async () => {
            let data;
            try {
                data = await load();
            } catch {
                data = null;
            }
            const response = Response.json(data, {
                headers: { "Cache-Control": `public, max-age=${data === null ? 30 : lifetime}` }
            });
            await cache.put(cacheKey, response).catch(() => {});
            return data;
        })().finally(() => pending.delete(url)));
    }
    return pending.get(url);
}

async function getBus(key, routeId, url) {
    const fetchItems = operation => getBusItems(key, routeId, operation).catch(() => null);
    const [positions, arrivalSample, path, stops] = await Promise.all([
        fetchItems("buspos/getBusPosByRtid"),
        fetchItems("arrive/getArrInfoByRouteAll").then(items => ({ items, sampledAt: Date.now() })),
        cachedJson(`${url}/path`, 21600, () => fetchItems("busRouteInfo/getRoutePath")),
        cachedJson(`${url}/stops`, 21600, () => fetchItems("busRouteInfo/getStaionByRoute"))
    ]);
    if (!positions && !arrivalSample.items && !path && !stops) return null;
    return {
        positions: positions?.map(({ vehId, plainNo, gpsY, gpsX, sectOrd, nextStId, trnstnid }) =>
            ({ vehId, plainNo, gpsY, gpsX, sectOrd, nextStId, trnstnid })) ?? null,
        arrivals: arrivalSample.items?.map(({ stId, staOrd, arrmsg1, arrmsg2 }) => ({ stId, staOrd, arrmsg1, arrmsg2 })) ?? null,
        arrivalsSampledAt: arrivalSample.items ? arrivalSample.sampledAt : null,
        path: path?.map(({ gpsX, gpsY }) => ({ gpsX, gpsY })) ?? null,
        stops: stops?.map(({ station, stationNm, seq, gpsX, gpsY, direction, stationNo, arsId, transYn, trnstnid }) =>
            ({ station, stationNm, seq, gpsX, gpsY, direction, stationNo, arsId, transYn, trnstnid })) ?? null
    };
}

export default {
    async fetch(request, env) {
        const { pathname, origin } = new URL(request.url);
        const busRoute = /^\/bus\/(541|4435)$/.exec(pathname)?.[1];
        if (!busRoute && pathname !== "/subway") return new Response(null, { status: 404 });
        if (request.method !== "GET") {
            return new Response(null, { status: 405, headers: { Allow: "GET" } });
        }
        if (request.headers.get("Origin") !== env.SITE_ORIGIN) {
            return new Response(null, { status: 403 });
        }

        const headers = { "Access-Control-Allow-Origin": env.SITE_ORIGIN, Vary: "Origin" };
        const key = busRoute ? env.SEOUL_BUS_KEY : env.SEOUL_SUBWAY_KEY;
        if (!key) {
            return Response.json({ error: "not_configured" }, { status: 503, headers });
        }

        const url = `${origin}${pathname}`;
        const data = busRoute
            ? await cachedJson(`${url}/snapshot-v2`, refreshSeconds, () => getBus(key, routeIds[busRoute], url))
            : await env.SUBWAY_FEED.getByName("line-3").fetch("https://subway.internal/").then(response => response.json());
        if (data === null) {
            return Response.json({ error: "upstream_unavailable" }, { status: 502, headers });
        }
        if (busRoute && Number.isFinite(data.arrivalsSampledAt)) {
            return Response.json({ ...data, arrivalAgeMs: Math.max(0, Date.now() - data.arrivalsSampledAt) }, { headers });
        }
        return Response.json(data, { headers });
    }
};

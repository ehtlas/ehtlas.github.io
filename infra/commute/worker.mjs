const stationNames = new Set([
    "압구정", "신사", "잠원", "고속터미널", "교대",
    "남부터미널", "양재", "매봉", "도곡", "대치"
]);
const refreshSeconds = 120;
const requestTimeout = 8000;
const routeIds = { "541": "100100574", "4435": "122000001" };
const pending = new Map();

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
    const [positions, arrivals, path, stops] = await Promise.all([
        fetchItems("buspos/getBusPosByRtid"),
        fetchItems("arrive/getArrInfoByRouteAll"),
        cachedJson(`${url}/path`, 21600, () => fetchItems("busRouteInfo/getRoutePath")),
        cachedJson(`${url}/stops`, 21600, () => fetchItems("busRouteInfo/getStaionByRoute"))
    ]);
    if (!positions && !arrivals && !path && !stops) return null;
    return {
        positions: positions?.map(({ vehId, plainNo, gpsY, gpsX, sectOrd, nextStId, trnstnid }) =>
            ({ vehId, plainNo, gpsY, gpsX, sectOrd, nextStId, trnstnid })) ?? null,
        arrivals: arrivals?.map(({ stId, staOrd, arrmsg1, arrmsg2 }) => ({ stId, staOrd, arrmsg1, arrmsg2 })) ?? null,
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
        const data = await cachedJson(url, refreshSeconds, async () => busRoute
            ? getBus(key, routeIds[busRoute], url)
            : { realtimePositionList: await getSubway(key) });
        if (data === null) {
            return Response.json({ error: "upstream_unavailable" }, { status: 502, headers });
        }
        return Response.json(data, { headers });
    }
};

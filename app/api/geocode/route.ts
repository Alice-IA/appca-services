import { NextResponse } from "next/server";

const NOMINATIM_BASE = "https://nominatim.openstreetmap.org";
const NOMINATIM_HEADERS = {
  "User-Agent": "PulsoWalletSaaS/1.0 (https://wallet.argus-ai.dev)",
  "Accept-Language": "es-MX,es;q=0.9,en;q=0.5",
  Accept: "application/json",
};

interface NominatimItem {
  display_name?: string;
  lat?: string;
  lon?: string;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim();
  const lat = url.searchParams.get("lat")?.trim();
  const lng = url.searchParams.get("lng")?.trim();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    if (lat && lng) {
      const latNum = Number(lat);
      const lngNum = Number(lng);
      if (
        !Number.isFinite(latNum) ||
        !Number.isFinite(lngNum) ||
        latNum < -90 ||
        latNum > 90 ||
        lngNum < -180 ||
        lngNum > 180
      ) {
        return NextResponse.json(
          { ok: false, error: "Coordenadas inválidas." },
          { status: 400 }
        );
      }

      const resp = await fetch(
        `${NOMINATIM_BASE}/reverse?format=jsonv2&lat=${encodeURIComponent(String(latNum))}&lon=${encodeURIComponent(String(lngNum))}&zoom=18&addressdetails=1`,
        {
          headers: NOMINATIM_HEADERS,
          signal: controller.signal,
          cache: "no-store",
        }
      );

      if (!resp.ok) {
        return NextResponse.json(
          { ok: false, error: "No fue posible obtener la dirección de estas coordenadas." },
          { status: 502 }
        );
      }

      const data = (await resp.json()) as NominatimItem;
      return NextResponse.json({
        ok: true,
        address: data.display_name ?? null,
        latitude: Number(latNum.toFixed(6)),
        longitude: Number(lngNum.toFixed(6)),
      });
    }

    if (q && q.length >= 2) {
      const resp = await fetch(
        `${NOMINATIM_BASE}/search?format=jsonv2&limit=5&addressdetails=1&q=${encodeURIComponent(q)}`,
        {
          headers: NOMINATIM_HEADERS,
          signal: controller.signal,
          cache: "no-store",
        }
      );

      if (!resp.ok) {
        return NextResponse.json(
          { ok: false, error: "No fue posible buscar la dirección en el mapa." },
          { status: 502 }
        );
      }

      const items = (await resp.json()) as NominatimItem[];
      const results = (Array.isArray(items) ? items : [])
        .map((item) => ({
          address: String(item.display_name ?? "").trim(),
          latitude: Number(Number(item.lat).toFixed(6)),
          longitude: Number(Number(item.lon).toFixed(6)),
        }))
        .filter(
          (r) =>
            r.address.length > 0 &&
            Number.isFinite(r.latitude) &&
            Number.isFinite(r.longitude)
        );

      return NextResponse.json({ ok: true, results });
    }

    return NextResponse.json(
      { ok: false, error: "Proporciona un parámetro q o lat/lng." },
      { status: 400 }
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "El servicio de geocodificación no respondió a tiempo." },
      { status: 504 }
    );
  } finally {
    clearTimeout(timer);
  }
}

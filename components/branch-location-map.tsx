"use client";

import "leaflet/dist/leaflet.css";
import { useCallback, useEffect, useRef, useState } from "react";
import type * as LeafletNS from "leaflet";

interface GeocodeResult {
  address: string;
  latitude: number;
  longitude: number;
}

export interface BranchLocationMapProps {
  address: string;
  latitude: number | null;
  longitude: number | null;
  interactive?: boolean;
  onLocationChange?: (next: {
    latitude: number;
    longitude: number;
    address?: string;
  }) => void;
}

const DEFAULT_CENTER: [number, number] = [20.5888, -100.3899]; // Querétaro / Centro de México

const TILE_URLS = {
  map: {
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
  },
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri",
  },
} as const;

export function BranchLocationMap({
  address,
  latitude,
  longitude,
  interactive = true,
  onLocationChange,
}: BranchLocationMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletNS.Map | null>(null);
  const markerRef = useRef<LeafletNS.Marker | null>(null);
  const tileLayerRef = useRef<LeafletNS.TileLayer | null>(null);
  const leafletRef = useRef<typeof LeafletNS | null>(null);
  const onLocationChangeRef = useRef(onLocationChange);
  const reverseGeocodeAbortRef = useRef<AbortController | null>(null);

  const [mapStyle, setMapStyle] = useState<"map" | "satellite">("map");
  const mapStyleRef = useRef(mapStyle);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<GeocodeResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [resolvingPin, setResolvingPin] = useState(false);
  const [mapNotice, setMapNotice] = useState<string | null>(null);

  const hasCoords =
    typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    typeof longitude === "number" &&
    Number.isFinite(longitude);

  const initialCoordsRef = useRef({ hasCoords, latitude, longitude });

  useEffect(() => {
    onLocationChangeRef.current = onLocationChange;
  }, [onLocationChange]);

  const reverseGeocode = useCallback(async (lat: number, lng: number) => {
    const roundedLat = Number(lat.toFixed(6));
    const roundedLng = Number(lng.toFixed(6));
    onLocationChangeRef.current?.({
      latitude: roundedLat,
      longitude: roundedLng,
    });

    reverseGeocodeAbortRef.current?.abort();
    const controller = new AbortController();
    reverseGeocodeAbortRef.current = controller;

    setResolvingPin(true);
    setMapNotice(null);
    try {
      const resp = await fetch(
        `/api/geocode?lat=${encodeURIComponent(String(roundedLat))}&lng=${encodeURIComponent(String(roundedLng))}`,
        { signal: controller.signal }
      );
      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        address?: string | null;
      } | null;
      if (!controller.signal.aborted && resp.ok && data?.ok && data.address) {
        onLocationChangeRef.current?.({
          latitude: roundedLat,
          longitude: roundedLng,
          address: data.address,
        });
      }
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      // Keep coordinates even if reverse geocode fails
    } finally {
      if (!controller.signal.aborted) {
        setResolvingPin(false);
      }
    }
  }, []);

  // Initialize Leaflet map on mount (client-only)
  useEffect(() => {
    let cancelled = false;
    let invalidateTimer: number | null = null;

    async function initMap() {
      if (!containerRef.current || mapRef.current) return;
      const L = await import("leaflet");
      if (cancelled || !containerRef.current) return;
      leafletRef.current = L;

      const initial = initialCoordsRef.current;
      const initialLat =
        initial.hasCoords && initial.latitude !== null
          ? initial.latitude
          : DEFAULT_CENTER[0];
      const initialLng =
        initial.hasCoords && initial.longitude !== null
          ? initial.longitude
          : DEFAULT_CENTER[1];
      const initialZoom = initial.hasCoords ? 16 : 6;

      const map = L.map(containerRef.current, {
        center: [initialLat, initialLng],
        zoom: initialZoom,
        zoomControl: true,
        scrollWheelZoom: true,
      });

      const styleCfg = TILE_URLS[mapStyleRef.current];
      const tile = L.tileLayer(styleCfg.url, {
        attribution: styleCfg.attribution,
        maxZoom: 19,
      }).addTo(map);

      const pinIcon = L.divIcon({
        className: "pulso-map-pin",
        html: `<div style="position:relative;width:34px;height:42px;transform:translate(-17px,-42px);filter:drop-shadow(0 4px 10px rgba(217,79,38,0.45));">
          <svg width="34" height="42" viewBox="0 0 34 42" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M17 0C7.61 0 0 7.61 0 17C0 29.75 17 42 17 42C17 42 34 29.75 34 17C34 7.61 26.39 0 17 0Z" fill="#D94F26"/>
            <circle cx="17" cy="16.5" r="6" fill="#FFFFFF"/>
          </svg>
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });

      const marker = L.marker([initialLat, initialLng], {
        draggable: interactive,
        icon: pinIcon,
      }).addTo(map);

      if (interactive) {
        map.on("click", (e: LeafletNS.LeafletMouseEvent) => {
          marker.setLatLng(e.latlng);
          void reverseGeocode(e.latlng.lat, e.latlng.lng);
        });

        marker.on("dragend", () => {
          const pos = marker.getLatLng();
          void reverseGeocode(pos.lat, pos.lng);
        });
      }

      mapRef.current = map;
      markerRef.current = marker;
      tileLayerRef.current = tile;

      // Ensure tiles size correctly inside flex/grid layouts
      invalidateTimer = window.setTimeout(() => {
        if (!cancelled) {
          map.invalidateSize();
        }
      }, 150);
    }

    void initMap();

    return () => {
      cancelled = true;
      if (invalidateTimer !== null) {
        window.clearTimeout(invalidateTimer);
      }
      reverseGeocodeAbortRef.current?.abort();
      reverseGeocodeAbortRef.current = null;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        markerRef.current = null;
        tileLayerRef.current = null;
      }
    };
  }, [interactive, reverseGeocode]);

  // Sync map & marker when selected branch coordinates change
  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker) return;

    if (hasCoords) {
      const current = marker.getLatLng();
      const moved =
        Math.abs(current.lat - latitude) > 0.00001 ||
        Math.abs(current.lng - longitude) > 0.00001;
      if (moved) {
        marker.setLatLng([latitude, longitude]);
        map.setView([latitude, longitude], Math.max(map.getZoom(), 16), {
          animate: true,
        });
      }
    }
  }, [hasCoords, latitude, longitude]);

  // Switch tile layer between Map and Satellite
  useEffect(() => {
    mapStyleRef.current = mapStyle;
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!map || !L) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }
    const cfg = TILE_URLS[mapStyle];
    tileLayerRef.current = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: 19,
    }).addTo(map);
  }, [mapStyle]);

  const handleSearchAddress = async (queryOverride?: string) => {
    const query = (queryOverride ?? searchQuery).trim() || address.trim();
    if (query.length < 2) {
      setMapNotice("Escribe una dirección o colonia para buscar en el mapa.");
      return;
    }

    setSearching(true);
    setMapNotice(null);
    setSearchResults([]);
    try {
      const resp = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`);
      const data = (await resp.json().catch(() => null)) as {
        ok?: boolean;
        results?: GeocodeResult[];
        error?: string;
      } | null;

      if (!resp.ok || !data?.ok) {
        setMapNotice(data?.error || "No se pudo buscar esa dirección.");
        return;
      }

      const results = data.results ?? [];
      if (results.length === 0) {
        setMapNotice("No se encontraron coincidencias. Intenta agregar ciudad o estado.");
        return;
      }

      if (results.length === 1) {
        applyGeocodeResult(results[0]);
      } else {
        setSearchResults(results);
      }
    } catch {
      setMapNotice("Error de red al buscar la dirección.");
    } finally {
      setSearching(false);
    }
  };

  const applyGeocodeResult = (result: GeocodeResult) => {
    setSearchResults([]);
    setSearchQuery("");
    setMapNotice(null);

    if (mapRef.current && markerRef.current) {
      markerRef.current.setLatLng([result.latitude, result.longitude]);
      mapRef.current.setView([result.latitude, result.longitude], 17, {
        animate: true,
      });
    }

    onLocationChange?.({
      latitude: result.latitude,
      longitude: result.longitude,
      address: result.address,
    });
  };

  const handleUseMyLocation = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setMapNotice("Tu navegador no soporta geolocalización.");
      return;
    }
    setMapNotice(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        if (mapRef.current && markerRef.current) {
          markerRef.current.setLatLng([lat, lng]);
          mapRef.current.setView([lat, lng], 17, { animate: true });
        }
        void reverseGeocode(lat, lng);
      },
      () => {
        setMapNotice("No se obtuvo permiso para acceder a tu ubicación.");
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  return (
    <div className="space-y-2.5">
      {interactive && (
        <div className="relative">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSearchAddress();
                }
              }}
              placeholder={
                address.trim()
                  ? `Buscar en el mapa (ej. ${address.trim()})`
                  : "Buscar calle, colonia o plaza en el mapa..."
              }
              className="min-w-[200px] flex-1 rounded-[8px] border border-[#18181f]/14 bg-white px-3.5 py-2 text-[13px] text-[#17171d] placeholder:text-[#17171d]/40 focus:border-[#d94f26] focus:outline-none focus:ring-2 focus:ring-[#d94f26]/16"
            />
            <button
              type="button"
              disabled={searching}
              onClick={() => void handleSearchAddress()}
              className="cursor-pointer rounded-[8px] bg-[#17171d] px-3.5 py-2 text-[12.5px] font-medium text-white transition-colors hover:bg-[#d94f26] disabled:opacity-50"
            >
              {searching ? "Buscando..." : "Ubicar en mapa"}
            </button>
            <button
              type="button"
              onClick={handleUseMyLocation}
              title="Usar mi ubicación actual"
              className="cursor-pointer rounded-[8px] border border-[#18181f]/14 bg-white px-3 py-2 text-[12.5px] font-medium text-[#17171d]/75 transition-colors hover:border-[#d94f26]/40 hover:text-[#d94f26]"
            >
              Mi ubicación
            </button>
          </div>

          {searchResults.length > 0 && (
            <div className="absolute left-0 right-0 top-full z-[1000] mt-1.5 max-h-56 overflow-y-auto rounded-xl border border-[#18181f]/12 bg-white p-1.5 shadow-lg">
              {searchResults.map((item, idx) => (
                <button
                  key={`${item.latitude}-${item.longitude}-${idx}`}
                  type="button"
                  onClick={() => applyGeocodeResult(item)}
                  className="block w-full cursor-pointer rounded-lg px-3 py-2 text-left text-[12.5px] text-[#17171d] transition-colors hover:bg-[#fef2ed] hover:text-[#c84b28]"
                >
                  {item.address}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {mapNotice && (
        <p className="rounded-lg border border-amber-500/25 bg-amber-50 px-3 py-1.5 text-[12px] text-amber-900">
          {mapNotice}
        </p>
      )}

      <div className="relative h-[280px] w-full overflow-hidden rounded-2xl border border-[#18181f]/12 bg-[#f5efe9] sm:h-[320px]">
        <div ref={containerRef} className="h-full w-full" />

        {/* Map / Satellite Toggle */}
        <div className="absolute right-3 top-3 z-[400] inline-flex overflow-hidden rounded-lg border border-[#18181f]/12 bg-white/95 text-[12px] shadow-xs">
          <button
            type="button"
            onClick={() => setMapStyle("map")}
            className={`cursor-pointer px-3 py-1.5 font-medium transition-colors ${
              mapStyle === "map"
                ? "bg-[#17171d] text-white"
                : "text-[#17171d]/65 hover:text-[#17171d]"
            }`}
          >
            Mapa
          </button>
          <button
            type="button"
            onClick={() => setMapStyle("satellite")}
            className={`cursor-pointer border-l border-[#18181f]/10 px-3 py-1.5 font-medium transition-colors ${
              mapStyle === "satellite"
                ? "bg-[#17171d] text-white"
                : "text-[#17171d]/65 hover:text-[#17171d]"
            }`}
          >
            Satélite
          </button>
        </div>

        {/* Bottom Coordinates & Address Pill */}
        <div className="pointer-events-none absolute bottom-3 left-3 right-3 z-[400] flex flex-wrap items-center justify-between gap-2">
          <span className="max-w-[70%] truncate rounded-lg border border-[#18181f]/10 bg-white/92 px-3 py-1.5 text-[11.5px] font-medium text-[#17171d] shadow-xs backdrop-blur-sm">
            {resolvingPin
              ? "Obteniendo dirección..."
              : address.trim() || "Haz clic o arrastra el pin en el mapa"}
          </span>
          <span className="rounded-lg bg-[#17171d]/85 px-2.5 py-1 font-mono text-[10.5px] text-white backdrop-blur-sm">
            {hasCoords
              ? `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`
              : "Clic o arrastra el pin"}
          </span>
        </div>
      </div>
    </div>
  );
}

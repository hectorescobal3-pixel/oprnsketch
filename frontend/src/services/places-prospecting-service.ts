// ==============================================================================
// OPENsketch Places Prospecting Service (Simulador Estilo Google Places API)
// Arquitetura desacoplada e pronta para substituição por Google Places API em produção
// ==============================================================================

import { getCurrentFirebaseIdToken } from './firebase-client';
import { getApiBaseUrl } from './user-plan-service';
import { STATE_CENTERS } from '../constants/brazil-states';
import { logClientWarning } from '../utils/safe-log';

export interface PlaceOpportunity {
  id: string;
  name: string;
  cnpj: string;
  profession: string;
  area: string;
  state: string;
  city: string;
  formattedAddress: string;
  coordinates: {
    lat: number;
    lng: number;
    x: number; // Posição X relativa no mapa SVG (0 - 100)
    y: number; // Posição Y relativa no mapa SVG (0 - 100)
  };
  rating: number;
  userRatingsTotal: number;
  phoneNumber: string;
  website?: string;
  email: string;
  fitScore: number;
  estimatedVolume: string;
  notes: string;
}


type SectorSearchSpec = {
  selectors: string[];
  terms: string[];
  allowedTags: Record<string, string[]>;
  nameKeywords: string[];
};

function getSectorSearchSpec(profFilter: string): SectorSearchSpec {
  const p = profFilter.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (p.includes('tecnologia') || p.includes('software') || p.includes('saas') || p.includes('ciberseguranca')) {
    return {
      selectors: ['["office"="it"]["name"]', '["shop"="computer"]["name"]', '["office"="telecommunication"]["name"]'],
      terms: ['tecnologia', 'software', 'informática', 'sistemas', 'desenvolvimento'],
      allowedTags: { office: ['it', 'telecommunication', 'software'], shop: ['computer', 'electronics', 'mobile_phone'] },
      nameKeywords: ['tecnologia', 'software', 'informatica', 'sistema', 'sistemas', 'tech', 'digital', 'computador', 'telecom', 'dados', 'cloud', 'saas', 'cyber'],
    };
  }
  if (p.includes('marketing') || p.includes('trafego') || p.includes('social media') || p.includes('publicidade')) {
    return {
      selectors: ['["office"="advertising_agency"]["name"]', '["office"="public_relations"]["name"]'],
      terms: ['agência de marketing', 'publicidade', 'marketing digital', 'comunicação', 'propaganda'],
      allowedTags: { office: ['advertising_agency', 'public_relations'] },
      nameKeywords: ['marketing', 'publicidade', 'propaganda', 'agencia', 'trafego', 'midia', 'social media', 'comunicacao', 'seo', 'branding'],
    };
  }
  if (p.includes('contabil') || p.includes('finan') || p.includes('bpo') || p.includes('tribut') || p.includes('consultoria') || p.includes('gestao')) {
    return {
      selectors: ['["office"="accountant"]["name"]', '["office"="financial"]["name"]', '["office"="tax_advisor"]["name"]'],
      terms: ['contabilidade', 'escritório contábil', 'consultoria financeira', 'assessoria contábil', 'auditoria'],
      allowedTags: { office: ['accountant', 'financial', 'tax_advisor', 'financial_advisor'] },
      nameKeywords: ['contabil', 'contador', 'contadora', 'finan', 'tribut', 'fiscal', 'auditoria', 'pericia', 'bpo', 'assessoria'],
    };
  }
  if (p.includes('recursos humanos') || p.includes('departamento pessoal') || p.includes('recrutamento') || p === 'rh' || p.includes(' rh')) {
    return {
      selectors: ['["office"="employment_agency"]["name"]'],
      terms: ['recursos humanos', 'recrutamento', 'agência de empregos', 'consultoria rh', 'treinamento'],
      allowedTags: { office: ['employment_agency'] },
      nameKeywords: ['recursos humanos', 'recrutamento', 'selecao', 'emprego', 'empregos', 'departamento pessoal', 'talentos', 'treinamento'],
    };
  }
  if (p.includes('direito') || p.includes('juridic') || p.includes('advocacia') || p.includes('advogad')) {
    return {
      selectors: ['["office"="lawyer"]["name"]', '["office"="notary"]["name"]'],
      terms: ['advocacia', 'escritório de advocacia', 'advogado', 'cartório', 'jurídico'],
      allowedTags: { office: ['lawyer', 'notary'] },
      nameKeywords: ['advocacia', 'advogad', 'juridic', 'cartorio', 'tabelionato', 'notario', 'direito', 'defensoria'],
    };
  }
  if (p.includes('saude') || p.includes('clinic') || p.includes('odonto') || p.includes('dent') || p.includes('psicolog') || p.includes('fisioterap') || p.includes('nutri')) {
    return {
      selectors: ['["amenity"="clinic"]["name"]', '["amenity"="doctors"]["name"]', '["amenity"="dentist"]["name"]', '["healthcare"]["name"]', '["amenity"="pharmacy"]["name"]'],
      terms: ['clínica médica', 'clínica odontológica', 'consultório', 'dentista', 'fisioterapia', 'psicologia'],
      allowedTags: { amenity: ['clinic', 'doctors', 'dentist', 'hospital', 'pharmacy'], healthcare: ['*'] },
      nameKeywords: ['clinica', 'odonto', 'dent', 'medic', 'consultorio', 'saude', 'hospital', 'psicolog', 'fisioterap', 'nutri', 'fono', 'laboratorio', 'farmacia'],
    };
  }
  if (p.includes('comercial') || p.includes('vendas') || p.includes('imove') || p.includes('imobil') || p.includes('corretor') || p.includes('seguro') || p.includes('sdr')) {
    return {
      selectors: ['["office"="estate_agent"]["name"]', '["office"="insurance"]["name"]', '["office"="property_management"]["name"]'],
      terms: ['imobiliária', 'corretora de seguros', 'vendas', 'representação comercial', 'consórcio'],
      allowedTags: { office: ['estate_agent', 'insurance', 'property_management'] },
      nameKeywords: ['imobiliaria', 'imoveis', 'corretor', 'corretora', 'seguros', 'consorcio', 'vendas', 'representacao', 'comercial'],
    };
  }
  if (p.includes('engenharia') || p.includes('constru') || p.includes('reforma') || p.includes('solar')) {
    return {
      selectors: ['["office"="engineer"]["name"]', '["office"="construction_company"]["name"]', '["craft"="builder"]["name"]', '["shop"="hardware"]["name"]'],
      terms: ['engenharia', 'construtora', 'construção civil', 'energia solar', 'material de construção'],
      allowedTags: { office: ['engineer', 'construction_company'], craft: ['builder', 'electrician', 'plumber'], shop: ['hardware', 'doityourself'] },
      nameKeywords: ['engenharia', 'engenheir', 'construtora', 'construcao', 'obra', 'reforma', 'solar', 'eletrica', 'predial', 'estrutural'],
    };
  }
  if (p.includes('arquitetura') || p.includes('design') || p.includes('interior') || p.includes('paisagismo')) {
    return {
      selectors: ['["office"="architect"]["name"]', '["office"="designer"]["name"]', '["shop"="interior_decoration"]["name"]', '["shop"="furniture"]["name"]'],
      terms: ['arquitetura', 'escritório de arquitetura', 'design de interiores', 'decoração', 'paisagismo'],
      allowedTags: { office: ['architect', 'designer'], shop: ['interior_decoration', 'furniture'] },
      nameKeywords: ['arquitetura', 'arquiteto', 'arquiteta', 'design', 'interiores', 'decoracao', 'paisagismo', 'moveis planejados'],
    };
  }
  if (p.includes('varejo') || p.includes('loja') || p.includes('mercad') || p.includes('comercio') || p.includes('e-commerce') || p.includes('pet shop')) {
    return {
      selectors: ['["shop"="supermarket"]["name"]', '["shop"="convenience"]["name"]', '["shop"="department_store"]["name"]', '["shop"="clothes"]["name"]', '["shop"="pet"]["name"]'],
      terms: ['supermercado', 'mercadinho', 'loja', 'comércio', 'pet shop'],
      allowedTags: { shop: ['supermarket', 'convenience', 'department_store', 'clothes', 'shoes', 'pet', 'cosmetics', 'mall', 'variety_store'] },
      nameKeywords: ['supermercado', 'mercadinho', 'mercado', 'minimercado', 'loja', 'magazine', 'varejo', 'pet shop', 'calcados', 'roupas', 'cosmeticos'],
    };
  }
  if (p.includes('gastronom') || p.includes('aliment') || p.includes('restaurante') || p.includes('padaria') || p.includes('confeitaria')) {
    return {
      selectors: ['["amenity"="restaurant"]["name"]', '["amenity"="fast_food"]["name"]', '["amenity"="cafe"]["name"]', '["shop"="bakery"]["name"]', '["shop"="confectionery"]["name"]'],
      terms: ['restaurante', 'lanchonete', 'pizzaria', 'padaria', 'confeitaria'],
      allowedTags: { amenity: ['restaurant', 'fast_food', 'cafe', 'bar', 'pub', 'ice_cream'], shop: ['bakery', 'confectionery', 'pastry', 'butcher'] },
      nameKeywords: ['restaurante', 'lanchonete', 'hamburgueria', 'pizzaria', 'padaria', 'confeitaria', 'doceria', 'cafeteria', 'cafe', 'marmita', 'churrascaria', 'bistro', 'sushi'],
    };
  }
  if (p.includes('logistic') || p.includes('transport') || p.includes('entrega') || p.includes('frete') || p.includes('distribuidora')) {
    return {
      selectors: ['["office"="logistics"]["name"]', '["office"="courier"]["name"]', '["shop"="wholesale"]["name"]', '["industrial"="warehouse"]["name"]'],
      terms: ['transportadora', 'logística', 'distribuidora', 'mudanças', 'entregas'],
      allowedTags: { office: ['logistics', 'courier', 'moving_company'], industrial: ['warehouse'], shop: ['wholesale'] },
      nameKeywords: ['transportadora', 'transporte', 'logistica', 'entregas', 'frete', 'mudancas', 'distribuidora', 'armazenagem', 'carga'],
    };
  }
  if (p.includes('industria') || p.includes('manufatura') || p.includes('fabrica') || p.includes('marcenaria') || p.includes('metalurg')) {
    return {
      selectors: ['["man_made"="works"]["name"]', '["industrial"]["name"]', '["craft"="carpenter"]["name"]', '["craft"="metal_construction"]["name"]'],
      terms: ['indústria', 'fábrica', 'marcenaria', 'metalúrgica', 'gráfica'],
      allowedTags: { man_made: ['works'], industrial: ['*'], craft: ['carpenter', 'metal_construction', 'welder', 'tailor', 'joiner'] },
      nameKeywords: ['industria', 'industrial', 'fabrica', 'manufatura', 'marcenaria', 'metalurgica', 'serralheria', 'confeccao', 'textil', 'grafica', 'embalagens'],
    };
  }
  if (p.includes('agro') || p.includes('pecuar') || p.includes('agricult') || p.includes('rural') || p.includes('hortifruti')) {
    return {
      selectors: ['["shop"="agrarian"]["name"]', '["shop"="farm"]["name"]', '["shop"="garden_centre"]["name"]', '["landuse"="farmyard"]["name"]'],
      terms: ['agronegócio', 'agropecuária', 'insumos agrícolas', 'hortifruti', 'cooperativa agrícola'],
      allowedTags: { shop: ['agrarian', 'farm', 'garden_centre'], landuse: ['farmyard'] },
      nameKeywords: ['agro', 'agropecuaria', 'agronegocio', 'fazenda', 'rural', 'pecuaria', 'agricola', 'lavoura', 'hortifruti', 'sementes', 'cooperativa'],
    };
  }
  if (p.includes('automotivo') || p.includes('mecan') || p.includes('oficina') || p.includes('auto')) {
    return {
      selectors: ['["shop"="car_repair"]["name"]', '["shop"="car_parts"]["name"]', '["amenity"="car_wash"]["name"]', '["shop"="tyres"]["name"]'],
      terms: ['oficina mecânica', 'autopeças', 'auto elétrica', 'lava jato', 'borracharia'],
      allowedTags: { shop: ['car_repair', 'car_parts', 'tyres', 'car', 'motorcycle'], amenity: ['car_wash', 'fuel'] },
      nameKeywords: ['oficina', 'mecanica', 'auto', 'autopecas', 'auto pecas', 'funilaria', 'lava jato', 'lava-jato', 'borracharia', 'pneus', 'alinhamento', 'retifica'],
    };
  }
  if (p.includes('educacao') || p.includes('curso') || p.includes('escola') || p.includes('idioma') || p.includes('mentoria')) {
    return {
      selectors: ['["amenity"="school"]["name"]', '["amenity"="college"]["name"]', '["amenity"="language_school"]["name"]', '["amenity"="training"]["name"]'],
      terms: ['escola', 'curso', 'idiomas', 'treinamento', 'faculdade'],
      allowedTags: { amenity: ['school', 'college', 'university', 'language_school', 'training', 'kindergarten'] },
      nameKeywords: ['escola', 'colegio', 'curso', 'cursos', 'idiomas', 'faculdade', 'universidade', 'ensino', 'treinamento', 'mentoria', 'instituto', 'educacao'],
    };
  }
  if (p.includes('beleza') || p.includes('estetica') || p.includes('salao') || p.includes('barbearia') || p.includes('manicure')) {
    return {
      selectors: ['["shop"="beauty"]["name"]', '["shop"="hairdresser"]["name"]', '["shop"="cosmetics"]["name"]'],
      terms: ['salão de beleza', 'barbearia', 'clínica de estética', 'manicure', 'estética'],
      allowedTags: { shop: ['beauty', 'hairdresser', 'cosmetics', 'perfumery'] },
      nameKeywords: ['salao', 'beleza', 'barbearia', 'barber', 'estetica', 'manicure', 'nail', 'sobrancelha', 'cilios', 'maquiagem', 'cabeleireir', 'spa'],
    };
  }
  if (p.includes('academia') || p.includes('fitness') || p.includes('musculacao') || p.includes('pilates') || p.includes('crossfit')) {
    return {
      selectors: ['["leisure"="fitness_centre"]["name"]', '["leisure"="sports_centre"]["name"]', '["sport"]["name"]'],
      terms: ['academia', 'pilates', 'crossfit', 'estúdio fitness', 'artes marciais'],
      allowedTags: { leisure: ['fitness_centre', 'sports_centre'], sport: ['*'] },
      nameKeywords: ['academia', 'fitness', 'musculacao', 'crossfit', 'pilates', 'yoga', 'personal', 'funcional', 'artes marciais', 'jiu', 'boxe', 'danca'],
    };
  }
  if (p.includes('fotografia') || p.includes('audiovisual') || p.includes('video') || p.includes('foto')) {
    return {
      selectors: ['["shop"="photo"]["name"]', '["amenity"="studio"]["name"]'],
      terms: ['estúdio fotográfico', 'fotografia', 'produtora de vídeo', 'audiovisual', 'foto'],
      allowedTags: { shop: ['photo'], amenity: ['studio'] },
      nameKeywords: ['fotografia', 'foto', 'estudio', 'studio', 'audiovisual', 'produtora', 'video', 'filmagem', 'filmes', 'reels'],
    };
  }
  if (p.includes('todas') || !p.trim()) {
    return {
      selectors: ['["office"]["name"]', '["shop"]["name"]', '["amenity"~"clinic|restaurant|school"]["name"]'],
      terms: ['empresa', 'escritório', 'comércio', 'clínica', 'consultoria'],
      allowedTags: {},
      nameKeywords: [],
    };
  }
  const freeTokens = p.split(/[\s,&/+-]+/).filter((t) => t.length >= 3);
  return {
    selectors: ['["office"]["name"]', '["shop"]["name"]', '["amenity"]["name"]'],
    terms: [profFilter.trim()],
    allowedTags: {},
    nameKeywords: freeTokens,
  };
}

function matchesProfessionStrictClient(
  tags: Record<string, string> | undefined,
  profFilter: string,
  spec: SectorSearchSpec
): boolean {
  const pLower = profFilter.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  if (!pLower || pLower.includes('todas')) return true;
  if (!tags) return false;
  const nameNorm = String(tags.name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!nameNorm) return false;

  for (const [key, allowedVals] of Object.entries(spec.allowedTags)) {
    const val = String(tags[key] || '').toLowerCase().trim();
    if (!val) continue;
    if (allowedVals.includes('*') || allowedVals.includes(val)) {
      return true;
    }
  }
  return spec.nameKeywords.some((kw) => nameNorm.includes(kw));
}

function hasRealPhone(phone?: string): boolean {
  const normalized = String(phone || '').trim().toLowerCase();
  return Boolean(
    normalized &&
      normalized !== 'sem telefone público' &&
      normalized !== 'sem telefone publico'
  );
}

function classifyPole(lat: number, lng: number, centerLat: number, centerLng: number): string {
  const poles = [
    { label: 'Polo 1 • Centro Comercial/Financeiro', lat: centerLat, lng: centerLng },
    { label: 'Polo 2 • Corredor Empresarial/Industrial', lat: centerLat + 0.045, lng: centerLng + 0.035 },
    { label: 'Polo 3 • Serviços & Expansão', lat: centerLat - 0.040, lng: centerLng - 0.035 },
  ];
  let best = poles[0];
  let bestDist = Infinity;
  for (const p of poles) {
    const d = (lat - p.lat) ** 2 + (lng - p.lng) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best.label;
}

export interface PlacesSearchFilter {
  query?: string;
  profession?: string;
  state?: string;
  city?: string;
  skipBackend?: boolean;
}

export class PlacesProspectingService {
  /**
   * Função utilitária para normalizar strings: remove acentos e converte para minúsculas.
   */
  public static normalizeString(str: string): string {
    return str
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  /**
   * Calcula o Fit Score dinamicamente conforme a aderência e sinergia com a profissão ativa.
   */
  public static calculateDynamicFitScore(placeProfession: string, placeArea: string, targetProfession?: string): number {
    if (!targetProfession || targetProfession.includes('Todas')) return 88;
    const normTarget = this.normalizeString(targetProfession);
    const normPlace = this.normalizeString(placeProfession);
    const normArea = this.normalizeString(placeArea);

    if (
      normPlace.includes(normTarget) ||
      normTarget.includes(normPlace) ||
      normArea.includes(normTarget) ||
      normTarget.includes(normArea)
    ) {
      return 97;
    }
    // Sinergia imobiliária
    if (
      (normTarget.includes('imove') || normTarget.includes('imobil') || normTarget.includes('corretor')) &&
      (normPlace.includes('engenharia') || normPlace.includes('constru') || normArea.includes('imove') || normArea.includes('imobil'))
    ) {
      return 94;
    }
    // Sinergia odontológica / saúde
    if (
      (normTarget.includes('saude') || normTarget.includes('odonto') || normTarget.includes('dent')) &&
      (normPlace.includes('saude') || normPlace.includes('clinica') || normArea.includes('odonto') || normArea.includes('saude'))
    ) {
      return 96;
    }
    return 62;
  }

  /**
   * Busca oportunidades com suporte a pesquisa textual inteligente e filtros combinados.
   * Roteia via Back-end seguro (/api/ai/prospection), com fallback OpenStreetMap client-side garantido.
   */
  public static async searchPlaces(filter: PlacesSearchFilter): Promise<PlaceOpportunity[]> {
    const apiBase = getApiBaseUrl();
    const prof = filter.profession || 'Todas as Profissões';
    const uf = (filter.state || 'TODOS').toUpperCase();
    const cityInput = (filter.city || filter.query || '').trim();

    if (!filter.skipBackend) {
      const backendController = new AbortController();
      const backendTimeout = setTimeout(() => backendController.abort(), 15000);
      try {
        const idToken = await getCurrentFirebaseIdToken();
        const response = await fetch(`${apiBase}/api/ai/prospection`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          credentials: 'include',
          signal: backendController.signal,
          body: JSON.stringify({ profession: prof, state: uf, city: cityInput }),
        });
        const ct = response.headers.get('content-type') || '';
        if (response.ok && ct.includes('application/json')) {
          const data = await response.json();
          if (Array.isArray(data?.opportunities)) {
            const mapped = (data.opportunities as Array<Partial<PlaceOpportunity> & { category?: string; address?: string; phone?: string; latitude?: number; longitude?: number }>).map((raw, idx) => {
              const lat = typeof raw.latitude === 'number' ? raw.latitude : (typeof raw.coordinates?.lat === 'number' ? raw.coordinates.lat : -14.235);
              const lng = typeof raw.longitude === 'number' ? raw.longitude : (typeof raw.coordinates?.lng === 'number' ? raw.coordinates.lng : -51.925);
              return {
                id: raw.id || `place-opp-${idx}`,
                name: raw.name || 'Empresa mapeada',
                cnpj: raw.cnpj || '',
                profession: raw.profession || prof,
                area: raw.area || raw.category || 'Comércio',
                state: raw.state || uf,
                city: raw.city || cityInput || 'Brasil',
                formattedAddress: raw.formattedAddress || raw.address || `${raw.city || ''} - ${raw.state || ''}`,
                coordinates: {
                  lat,
                  lng,
                  x: Number(((lng + 180) * (100 / 360)).toFixed(2)),
                  y: Number(((90 - lat) * (100 / 180)).toFixed(2)),
                },
                rating: typeof raw.rating === 'number' ? raw.rating : 4.7,
                userRatingsTotal: typeof raw.userRatingsTotal === 'number' ? raw.userRatingsTotal : 1,
                phoneNumber: raw.phoneNumber || raw.phone || 'Sem telefone público',
                website: raw.website || '',
                email: raw.email || '',
                fitScore: typeof raw.fitScore === 'number' ? raw.fitScore : 88,
                estimatedVolume: raw.estimatedVolume || 'Dados reais OpenStreetMap',
                notes: raw.notes || 'Estabelecimento mapeado nos 3 polos.',
              };
            });
            mapped.sort((a, b) => Number(hasRealPhone(b.phoneNumber)) - Number(hasRealPhone(a.phoneNumber)));
            return mapped;
          }
        }
      } catch (err: unknown) {
        logClientWarning('placesProspecting.backendFallback', err);
      } finally {
        clearTimeout(backendTimeout);
      }
    }

    // Fallback direto client-side nos 3 Polos Empresariais/Industriais (Overpass + Nominatim)
    const ufMeta = STATE_CENTERS[uf] || STATE_CENTERS.SP;
    const targetCity = cityInput || ufMeta.capital;
    let centerLat = ufMeta.lat;
    let centerLng = ufMeta.lng;

    if (cityInput) {
      const geoController = new AbortController();
      const geoTimeout = setTimeout(() => geoController.abort(), 5000);
      try {
        const geoRes = await fetch(
          `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
            uf === 'TODOS' ? `${targetCity}, Brazil` : `${targetCity}, ${uf}, Brazil`
          )}&format=json&limit=1`,
          { signal: geoController.signal }
        );
        if (geoRes.ok) {
          const geoItems = (await geoRes.json()) as Array<{ lat?: string | number; lon?: string | number; display_name?: string }>;
          if (geoItems?.[0]) {
            centerLat = Number(geoItems[0].lat) || centerLat;
            centerLng = Number(geoItems[0].lon) || centerLng;
          }
        }
      } catch (err: unknown) {
        logClientWarning('placesProspecting.osm_9753', err);
      } finally {
        clearTimeout(geoTimeout);
      }
    }

    const spec = getSectorSearchSpec(prof);
    const poles = [
      { lat: Number(centerLat.toFixed(6)), lng: Number(centerLng.toFixed(6)) },
      { lat: Number((centerLat + 0.045).toFixed(6)), lng: Number((centerLng + 0.035).toFixed(6)) },
      { lat: Number((centerLat - 0.040).toFixed(6)), lng: Number((centerLng - 0.035).toFixed(6)) },
    ];
    const buildOverpassFallbackQuery = (selectors: string[], radiusMeters: number) =>
      `[out:json][timeout:12];${poles
        .map((p) => `(${selectors.map((s) => `nwr${s}(around:${radiusMeters},${p.lat},${p.lng});`).join('')});out center 15;`)
        .join('')}`;
    const query = buildOverpassFallbackQuery(spec.selectors, 15000);

    const seen = new Set<string>();
    const results: PlaceOpportunity[] = [];
    const ovController = new AbortController();
    const ovTimeout = setTimeout(() => ovController.abort(), 12000);
    const pushOverpassElements = (elements: Array<{ id?: number | string; lat?: number; lon?: number; center?: { lat?: number; lon?: number }; tags?: Record<string, string> }>) => {
      for (const el of elements) {
        const name = String(el?.tags?.name || '').trim();
        if (!name || seen.has(name.toLowerCase())) continue;
        if (!matchesProfessionStrictClient(el?.tags, prof, spec)) continue;
        seen.add(name.toLowerCase());
        const lat = Number(el.lat ?? el.center?.lat) || centerLat;
        const lng = Number(el.lon ?? el.center?.lon) || centerLng;
        const poleLabel = classifyPole(lat, lng, centerLat, centerLng);
        results.push({
          id: `osm-${el.id}`,
          name,
          cnpj: '',
          profession: prof,
          area: poleLabel,
          state: uf === 'TODOS' ? 'BR' : uf,
          city: targetCity,
          formattedAddress: `${el?.tags?.['addr:street'] || targetCity} • ${poleLabel}`,
          coordinates: {
            lat,
            lng,
            x: Number(((lng + 180) * (100 / 360)).toFixed(2)),
            y: Number(((90 - lat) * (100 / 180)).toFixed(2)),
          },
          rating: 4.8,
          userRatingsTotal: 12,
          phoneNumber: el?.tags?.phone || el?.tags?.['contact:phone'] || 'Sem telefone público',
          website: el?.tags?.website || '',
          email: el?.tags?.email || '',
          fitScore: 91,
          estimatedVolume: 'Mapeamento 3 Polos',
          notes: `${poleLabel} — Mapeado via OpenStreetMap`,
        });
        if (results.length >= 15) break;
      }
    };
    try {
      const ovRes = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: ovController.signal,
      });
      if (ovRes.ok) {
        const ovJson = (await ovRes.json()) as { elements?: Array<{ id?: number | string; lat?: number; lon?: number; center?: { lat?: number; lon?: number }; tags?: Record<string, string> }> };
        pushOverpassElements(ovJson.elements || []);
      }
    } catch (err: unknown) {
      logClientWarning('placesProspecting.osm_12295', err);
    } finally {
      clearTimeout(ovTimeout);
    }

    results.sort((a, b) => Number(hasRealPhone(b.phoneNumber)) - Number(hasRealPhone(a.phoneNumber)));
    return results;
  }
}

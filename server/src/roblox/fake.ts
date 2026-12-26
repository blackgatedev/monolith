import { D, H } from './catalog.ts';
export const day = () => Math.floor(Date.now() / D) * D;
export const demoPriceAge = 19;
export const demoProducts = [
  { id: '101', name: 'VIP Pass', price: 399, isForSale: true },
  { id: '102', name: '2× Coins', price: 49, isForSale: true },
  { id: '103', name: 'Coin Pouch', price: 25, isForSale: true },
  { id: '104', name: 'Golden Pickaxe', price: 40, isForSale: true },
  { id: '105', name: 'Coin Vault', price: 99, isForSale: true },
  { id: '106', name: 'Mystery Pet Egg', price: 75, isForSale: true },
];
const base: Record<string, number> = {
  DailyActiveUsers: 12500,
  MonthlyActiveUsers: 102000,
  DailyRevenue: 45000,
  PayingUsers: 375,
  PayingUsersCVR: 0.03,
  AverageRevenuePerUser: 3.6,
  AverageRevenuePerPayingUser: 120,
  AveragePlayTimeMinutesPerDAU: 31,
  AverageSessionLengthMinutes: 16,
  Visits: 22000,
  TotalPlayTimeHours: 6458,
  ForwardD1Retention: 0.26,
  ForwardD7Retention: 0.13,
  ForwardD30Retention: 0.06,
  DauMauStickiness: 0.123,
  PeakConcurrentPlayers: 830,
  ClientFpsP10: 45,
  ClientCrashRate15m: 0.008,
  ClientMemoryUsageP90: 980000000,
  ServerFrameRateP10: 55,
  ServerCrashCount: 3,
  UniqueUsersWithImpressions: 125000,
  UniqueUsersWithClicks: 15000,
  UniqueUsersWithPlaySessions: 7300,
  ClickCVR: 0.12,
  ImpressionCVR: 0.06,
  EndToEndCVR: 0.058,
  RFYPlayThroughRate: 0.05,
  SponsoredAdsSpendUsd: 320,
  TotalAbuseReports: 12,
  ThumbnailQualifiedPTR: 0.04,
  ThumbnailAverageSessionLengthMinutes: 14,
  ThumbnailImpressions: 45000,
  MemoryUsageP90: 1500000000,
  EconomyAverageWalletBalance: 1200,
};
const groups: Record<string, string[]> = {
  Platform: ['Phone', 'Computer'],
  Country: ['US', 'BR'],
  AgeGroupV2: ['13-17', '18+'],
  UserO18Eligibility: ['Eligible', 'Ineligible'],
  ProductType: ['GamePass', 'DeveloperProduct'],
  IsNewUser: ['true', 'false'],
  AdId: Array.from({ length: 30 }, (_, i) => (i < 15 ? 'summer' : 'spring') + (i % 15)),
  CampaignId: ['golf', 'garden'],
  OperatingSystem: ['Windows', 'Android'],
  AgeGroup: ['13-17', '18+'],
  Gender: ['Male', 'Female'],
  AcquisitionSource: ['Sponsored Ads', 'Organic'],
  FirstPlayAcquisitionSource: ['Sponsored Ads', 'Organic'],
  ProductKey: demoProducts.map((p) => p.id),
  DataStoreStatus: ['Success', 'Throttled'],
  FunnelStep: ['1 Spawn', '2 Start tutorial', '3 Finish tutorial'],
  JourneyName: ['FirstPlay'],
  FromNode: ['Spawn'],
  ToNode: ['Green'],
  FlowType: ['Source', 'Sink'],
  ItemSku: ['Coins'],
  CustomEventName: [
    'Craft',
    'ProductBuyer:104',
    'NewProductBuyer:104',
    'FirstPlaySpendRobux:Organic',
    'FirstPlaySpendRobux:Sponsored Ads',
  ],
  FunnelName: ['Onboarding', 'WarmUp'],
  SessionTimeBucket: ['0-60', '60+'],
  ThumbnailAsset: ['123', '456'],
  CohortDay: Array.from({ length: 31 }, (_, i) => String(i)),
  CohortWeek: Array.from({ length: 12 }, (_, i) => String(i)),
  PlaceVersion: ['141', '142'],
};
export function fake(path: string, b: any, instrumented = true) {
  const end = day(),
    m = b?.metric as string;
  if (path.startsWith('/ads-management/')) {
    if (b?.status) {
      if (Object.keys(b).length !== 1 || !['ACTIVE', 'PAUSED'].includes(b.status))
        throw new Error('Unexpected campaign mutation');
      return { status: b.status };
    }
    if (path.includes('billing-accounts'))
      return {
        billingAccounts: [
          {
            id: 'demo',
            paymentStatus: 'ACTION_REQUIRED',
            paymentStatusReason: 'NO_PAYMENT_METHOD',
            adCreditBalanceMicros: '50000000',
            outstandingBalanceMicros: '4500000',
          },
        ],
      };
    if (path.endsWith('/ads'))
      return {
        ads: groups
          .AdId!.filter((id) => id.startsWith(path.includes('/golf/') ? 'summer' : 'spring'))
          .map((id) => ({
            id,
            creativeAssetId: id,
            reviewStatus: 'APPROVED',
            deliveryStatus: path.includes('/golf/') ? 'NOT_SERVING' : 'SERVING',
            status: 'ACTIVE',
          })),
      };
    return {
      campaigns: ['golf', 'garden'].map((id, i) => ({
        id,
        targetUniverseId: 'demo',
        name: i ? 'Spring Garden' : 'Golf Summer',
        billingAccountId: 'demo',
        objective: 'PLAYS',
        status: i ? 'ACTIVE' : 'PAUSED',
        deliveryStatus: i ? 'SERVING' : 'NOT_SERVING',
        paymentType: 'CREDIT_CARD',
        creator: { userId: '42' },
        targeting: { audienceType: 'ALL_PLAYERS', devices: ['PHONE', 'COMPUTER'] },
        bid: { strategy: 'MAXIMIZE_PLAYS' },
        schedule: {
          startTime: new Date(end - (i ? 16 : 28) * D).toISOString(),
          durationInDays: i ? 18 : 5,
          endTime: new Date(end + (i ? 2 : -23) * D).toISOString(),
        },
        budget: { type: 'LIFETIME', amountMicros: i ? '60000000' : '30000000' },
      })),
    };
  }
  if (!b) {
    if (path.includes('/versions'))
      return {
        placeVersions: [
          { versionNumber: 143, createTime: new Date(Math.floor(Date.now() / H) * H - 9 * H).toISOString() },
          { versionNumber: 142, createTime: new Date(end - 5 * D).toISOString() },
        ],
      };
    if (path.includes('/creator'))
      return { gamePasses: demoProducts.slice(0, 1), developerProducts: demoProducts.slice(1) };
    return { displayName: 'Moonlight Valley', rootPlaceId: '12345' };
  }
  const enabled = instrumented || !/^Funnel|^Custom|^Economy/.test(m);
  if (b.dimensions)
    return {
      done: true,
      response: {
        values: b.dimensions.map((dimension: string) => ({
          dimension,
          values: (enabled ? (groups[dimension] ?? []) : []).map((value) => ({ value })),
        })),
      },
    };
  const step =
    b.granularity === 'None'
      ? Date.parse(b.endTime) - Date.parse(b.startTime)
      : b.granularity === 'OneHour'
        ? H
        : b.granularity === 'OneWeek'
          ? 7 * D
          : D;
  let sets: Record<string, string>[] = [{}];
  for (const dim of b.breakdown ?? [])
    sets = sets.flatMap((d) => (groups[dim] ?? []).map((value) => ({ ...d, [dim]: value })));
  const warm = b.filter?.some((x: any) => x.dimension === 'FunnelName' && x.values[0] === 'WarmUp');
  if (warm) sets = ['1', '2', '3', '4'].map((FunnelStep) => ({ FunnelStep }));
  const values = enabled
    ? sets.map((d) => {
        const dataPoints = [];
        for (let t = Date.parse(b.startTime); t < Date.parse(b.endTime); t += step) {
          const age = (end - t) / D,
            recent = age <= 5,
            phone = d.Platform === 'Phone',
            paid = d.FirstPlayAcquisitionSource === 'Sponsored Ads';
          if (
            t + step > Date.now() ||
            (step === H && m === 'ItemMonetizationRevenue' && t + 2 * H > Date.now()) ||
            (age < Number(m.match(/^ForwardD(\d+)/)?.[1] ?? 0) + 1 && m.startsWith('Forward')) ||
            (d.PlaceVersion && recent !== (d.PlaceVersion === '142'))
          )
            continue;
          const wave = ([0, 6].includes(new Date(t).getUTCDay()) ? 1.28 : 1) * (1 + 0.025 * Math.sin((t / D) * 1.7));
          let v = base[m] ?? 100;
          if (
            m === 'DailyActiveUsers' ||
            m === 'PayingUsers' ||
            m === 'DailyRevenue' ||
            m === 'Visits' ||
            m === 'TotalPlayTimeHours' ||
            m === 'PeakConcurrentPlayers'
          )
            v *= wave;
          if (d.AcquisitionSource || (d.IsNewUser && !d.FirstPlayAcquisitionSource)) v *= 0.5;
          const golf = age <= 28 && age > 24;
          if (m === 'DailyActiveUsers' && golf && (!d.AcquisitionSource || d.AcquisitionSource === 'Sponsored Ads'))
            v *= d.AcquisitionSource ? 1.6 : 1.3;
          if (m.startsWith('SponsoredAds')) {
            const summer = d.CampaignId === 'golf' || d.AdId?.startsWith('summer');
            const runs = d.AdId || d.CampaignId ? (summer ? golf : age <= 16) : golf || age <= 16;
            const k = d.AdId ? Number(d.AdId.replace(/\D/g, '')) : 0;
            const scale = d.AdId ? 1 / 15 : Object.keys(d).length && !d.CampaignId?.length ? 0.5 : 1;
            const clicks = d.AdId ? (k === 0 ? 3 : k === 1 ? 0.25 : 11.75 / 13) : 1;
            v = runs
              ? (scale * (m.endsWith('Usd') ? (golf ? 6.5 : 5.6) : m.endsWith('Clicks') ? 900 * clicks : 50000)) /
                (step === H ? 24 : 1)
              : 0;
          }
          if (paid && age <= 16 && /^ForwardD(7|30)/.test(m)) v *= 0.4;
          if (m === 'PayingUsersCVR' && d.Country) v *= d.Country === 'US' ? 1.4 : 0.6;
          if (recent && d.Country === 'BR') {
            if (m === 'PayingUsersCVR') v *= 0.5;
            if (m === 'AveragePlayTimeMinutesPerDAU') v *= 1.5;
          }
          if (m === 'DailyRevenue' && d.Platform) v *= phone ? (recent ? 0.5 : 0.6) : 0.4;
          if (m === 'DailyRevenue' && (d.Country || d.AgeGroupV2)) v *= 0.5;
          if (m === 'DailyRevenue' && d.UserO18Eligibility) v *= d.UserO18Eligibility === 'Eligible' ? (d.Country ? 0.4 : 0.3) : d.Country ? 0.6 : 0.7;
          if (recent && m === 'PayingUsers') v *= 0.7;
          if (recent && m === 'AverageRevenuePerPayingUser') v /= 0.7;
          if (m === 'RFYPlayThroughRate' && (age <= 2 || (age > 42 && (age - 1) % 21 < 9))) v *= 0.65;
          if (m === 'DailyActiveUsers' && age + 7 > 42 && (age + 6) % 21 < 9) v *= 0.8;
          if (m === 'DailyActiveUsers' || m === 'PayingUsers')
            v *= d.Platform
              ? phone
                ? 0.6
                : 0.4
              : d.FirstPlayAcquisitionSource
                ? (paid ? (golf ? 0.6 : 0.3) : golf ? 0.7 / 1.3 : 0.7) * 0.35
                : d.Country || d.AgeGroupV2
                  ? 0.5
                  : 1;
          if (m === 'ForwardD1Retention')
            v =
              paid && (age <= 16 || golf)
                ? golf
                  ? 0.03
                  : age >= 9
                    ? 0.32
                    : 0.08
                : recent && phone
                  ? 0.14
                  : recent && !Object.keys(d).length
                    ? 0.19
                    : 0.26;
          if (recent && (phone || d.PlaceVersion))
            v *=
              (
                {
                  ClientCrashRate15m: 3,
                  ClientFpsP10: 0.58,
                  AverageSessionLengthMinutes: 0.72,
                  ClientMemoryUsageP90: 1.35,
                } as Record<string, number>
              )[m] ?? 1;
          if (m === 'ItemMonetizationRevenue') {
            const breakout = age <= 3 ? 12000 : 6000;
            const vip = age <= demoPriceAge ? 88 * 399 : 100 * 299,
              crate = 18000,
              other = age <= 10 ? 15788 : 21000;
            v =
              (d.ProductKey === '101' || d.ProductType === 'GamePass'
                ? vip
                : d.ProductKey === '102'
                  ? crate
                  : d.ProductKey === '103'
                    ? other
                    : d.ProductKey === '104'
                      ? breakout
                      : d.ProductKey === '105'
                        ? 4950
                        : d.ProductKey === '106'
                          ? 4500
                          : d.ProductType
                            ? crate + other + breakout + 9450
                            : vip + crate + other + breakout + 9450) / (step === H ? 24 : 1);
            if (step === H && t >= end) v *= 0.81;
          }
          if (step === H) {
            const live = t >= Math.floor(Date.now() / H) * H - 9 * H;
            const old = t >= end - 5 * D && t < end - 4 * D;
            if (live || old) {
              if (m === 'ClientCrashRate15m') v *= live ? 4.5 : 3;
              if (m === 'ClientFpsP10') v *= live ? 0.45 : 0.65;
            }
          }
          const event = b.filter?.find((f: any) => f.dimension === 'CustomEventName')?.values[0];
          if (event === 'ProductBuyer:104') v = age <= 3 ? 150 : 100;
          if (event === 'NewProductBuyer:104') v = age <= 3 ? 85 : 35;
          if (event?.startsWith('FirstPlaySpendRobux:'))
            v = 12500 * wave * 0.35 * (event.endsWith('Organic') ? 0.7 * 4 : 0.3 * 1.5);
          if (m === 'DataStoreRequestsByStatus')
            v = d.DataStoreStatus === 'Success' ? 80000 : age <= 2 ? 3000 : age <= 4 ? 6500 : 140;
          if (paid && d.Platform && m === 'ForwardD1Retention') v = phone ? 0.05 : 0.28;
          if (d.FunnelStep)
            v = warm
              ? 5000 - Number(d.FunnelStep) * 100
              : [5000, 3900, age <= 7 ? 1600 : 3400][Number(d.FunnelStep[0]) - 1]!;
          if (d.SessionTimeBucket) v = d.SessionTimeBucket === '0-60' ? 350 : 3400;
          if (d.FlowType) v = d.FlowType === 'Source' ? 8000 : 7900;
          if (d.CohortDay || d.CohortWeek) {
            const n = Number(d.CohortDay ?? d.CohortWeek);
            if (t + (n + 1) * step > end) continue;
            v = n ? 0.28 / Math.sqrt(n) : 1;
          }
          dataPoints.push({
            time: new Date(t).toISOString(),
            value: !m.endsWith('Usd') && v > 2 ? Math.round(v) : v,
            status: 'Valid',
          });
        }
        return {
          breakdowns: Object.entries(d).map(([dimension, value]) => ({
            dimension,
            value,
            displayValue: warm
              ? ['Round Started', '1 Hole Played', '2 Holes Played', 'Round Finished'][Number(value) - 1]
              : undefined,
          })),
          dataPoints,
        };
      })
    : [];
  return { done: true, response: { values } };
}

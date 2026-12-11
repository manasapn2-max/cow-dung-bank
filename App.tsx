import { onAuthStateChanged, type User } from 'firebase/auth';
import { ArrowRight, Leaf } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FarmerPortal } from './components/FarmerPortal';
import { type AppRoute, Navbar } from './components/Navbar';
import { RegistrationFlow } from './components/RegistrationFlow';
import { auth } from './firebase';

const CIRCULAR_LOOP = [
  {
    step: '01. Register Biomass',
    detail:
      'Log cow dung or crop residue volume and receive a one-time verification code by SMS.',
  },
  {
    step: '02. GPS Milk-Run Collection',
    detail:
      'Nearby farms cluster automatically so collection tankers dispatch on optimized routes.',
  },
  {
    step: '03. Biogas Generation',
    detail:
      'Organic feedstock enters anaerobic digesters to produce clean, renewable bio-methane.',
  },
  {
    step: '04. Bio-Slurry Return',
    detail:
      'Nutrient-rich organic bio-slurry returns to participating farms to restore soil fertility.',
  },
];

function parseRouteFromLocation(): { route: AppRoute; portalRef: string } {
  const path = window.location.pathname.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  const portalRef = (params.get('ref') || '').trim();

  if (path.startsWith('/admin')) {
    return { route: 'admin', portalRef: '' };
  }
  if (path.startsWith('/portal') || portalRef.length > 0) {
    return { route: 'portal', portalRef };
  }
  return { route: 'home', portalRef: '' };
}

export default function App() {
  const initial = parseRouteFromLocation();
  const [route, setRoute] = useState<AppRoute>(initial.route);
  const [portalRef, setPortalRef] = useState<string>(initial.portalRef);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [plantImgFailed, setPlantImgFailed] = useState(false);
  const [slurryImgFailed, setSlurryImgFailed] = useState(false);

  const registrationRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const next = parseRouteFromLocation();
      setRoute(next.route);
      if (next.portalRef) setPortalRef(next.portalRef);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (nextRoute: AppRoute, refCode?: string) => {
    setRoute(nextRoute);
    if (nextRoute === 'portal') {
      const nextUrl = refCode ? `/portal?ref=${encodeURIComponent(refCode)}` : '/portal';
      if (refCode) setPortalRef(refCode);
      window.history.pushState({}, '', nextUrl);
    } else if (nextRoute === 'admin') {
      window.history.pushState({}, '', '/admin');
    } else {
      window.history.pushState({}, '', '/');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const scrollToRegistration = () => {
    if (route !== 'home') {
      navigate('home');
      setTimeout(() => {
        registrationRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 80);
    } else {
      registrationRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-[#1F2937]">
        <Navbar
          activeRoute={route}
          onNavigate={(r) => navigate(r)}
          onQuickRegister={scrollToRegistration}
        />

        <main className="flex-1">
          {route === 'home' && (
            <div>
              {/* Hero Section */}
              <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-10 sm:pt-14 pb-12">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
                  <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
                    <p className="text-xs font-medium text-[#1B4332]/75">
                      Circular Rural Bio-Energy · Farmer Biomass Intake
                    </p>
                    <h1
                      className="font-bold tracking-tight text-[#1B4332] leading-[1.12]"
                      style={{
                        fontSize: 'clamp(2.25rem, 4vw, 3.35rem)',
                        textWrap: 'balance',
                      }}
                    >
                      Turn farm biomass into clean biogas and living soil.
                    </h1>
                    <p className="text-base sm:text-lg text-[#1F2937]/80 leading-relaxed max-w-xl">
                      Register your cow dung or crop residue in two minutes. Our GPS milk-run network clusters nearby farms for collection and returns processed organic bio-slurry to your fields.
                    </p>
                    <div className="flex flex-wrap items-center gap-4 pt-1">
                      <button
                        type="button"
                        onClick={scrollToRegistration}
                        className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#1B4332] hover:bg-[#153527] text-white text-sm font-semibold transition-colors cursor-pointer min-h-[44px]"
                      >
                        <span>Register Your Biomass</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate('portal')}
                        className="inline-flex items-center justify-center px-5 py-3 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-sm font-medium text-[#1F2937] transition-colors cursor-pointer min-h-[44px]"
                      >
                        Track Collection Status
                      </button>
                    </div>
                  </div>

                  <div className="lg:col-span-6">
                    <div className="h-64 sm:h-80 lg:h-full min-h-[320px] rounded-2xl overflow-hidden border border-stone-200 bg-[#1B4332]/5">
                      {!heroImgFailed ? (
                        <img
                          src="/src/assets/images/hero_circular_farm_1796980917441.jpg"
                          alt="Sustainable dairy farm pastures beside a rural community biogas digester facility at sunrise"
                          referrerPolicy="no-referrer"
                          onError={() => setHeroImgFailed(true)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-gradient-to-br from-[#1B4332]/10 via-[#52B788]/10 to-[#D4A373]/15">
                          <Leaf className="w-10 h-10 text-[#1B4332] mb-2" />
                          <p className="text-sm font-medium text-[#1B4332]">
                            Circular Dairy & Biogas Hub
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* 4-Step Circular Loop Strip */}
                <div className="mt-10 pt-8 border-t border-stone-200/90 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                  {CIRCULAR_LOOP.map((item) => (
                    <div key={item.step} className="space-y-1.5">
                      <h2 className="text-sm font-bold text-[#1B4332]">
                        {item.step}
                      </h2>
                      <p className="text-sm text-[#1F2937]/75 leading-relaxed">
                        {item.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </section>

              {/* Live Farmer Registration + Visual Proof */}
              <section
                ref={registrationRef}
                className="border-t border-stone-200/80 bg-white/50 py-12 sm:py-16"
              >
                <div className="max-w-6xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
                  <div className="lg:col-span-5 space-y-6">
                    <div className="space-y-2">
                      <h2 className="text-2xl sm:text-3xl font-bold text-[#1B4332] tracking-tight">
                        Live Farmer Registration
                      </h2>
                      <p className="text-sm sm:text-base text-[#1F2937]/75 leading-relaxed">
                        Once submitted, a one-time verification code is sent by SMS to your mobile phone.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-5">
                      <figure className="space-y-2.5">
                        <div className="aspect-[4/3] rounded-2xl overflow-hidden border border-stone-200 bg-[#1B4332]/5">
                          {!plantImgFailed ? (
                            <img
                              src="/src/assets/images/biogas_plant_facility_1796980917256.jpg"
                              alt="Community anaerobic biogas digester dome and stainless steel gas piping"
                              referrerPolicy="no-referrer"
                              onError={() => setPlantImgFailed(true)}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center bg-[#1B4332]/10 text-[#1B4332] text-sm font-medium">
                              Biogas Processing Plant
                            </div>
                          )}
                        </div>
                        <figcaption className="text-xs text-[#1F2937]/70">
                          Anaerobic Digester Hub · 500 kg cluster dispatch threshold
                        </figcaption>
                      </figure>

                      <figure className="space-y-2.5">
                        <div className="aspect-[4/3] rounded-2xl overflow-hidden border border-stone-200 bg-[#1B4332]/5">
                          {!slurryImgFailed ? (
                            <img
                              src="/src/assets/images/bioslurry_crop_soil_1796980917258.jpg"
                              alt="Young green crops growing in dark organic bio-slurry enriched soil"
                              referrerPolicy="no-referrer"
                              onError={() => setSlurryImgFailed(true)}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center bg-[#52B788]/15 text-[#1B4332] text-sm font-medium">
                              Organic Bio-Slurry Return
                            </div>
                          )}
                        </div>
                        <figcaption className="text-xs text-[#1F2937]/70">
                          Processed Bio-Slurry · Nutrient-dense organic fertilizer returned to farms
                        </figcaption>
                      </figure>
                    </div>
                  </div>

                  <div className="lg:col-span-7">
                    <RegistrationFlow
                      currentUser={currentUser}
                      onTrackRef={(refCode) => navigate('portal', refCode)}
                    />
                  </div>
                </div>
              </section>
            </div>
          )}

          {route === 'portal' && (
            <FarmerPortal
              initialRef={portalRef}
              currentUser={currentUser}
              authReady={authReady}
            />
          )}

          {route === 'admin' && <AdminDashboard />}
        </main>

        <footer className="border-t border-stone-200/80 bg-[#FAF9F6] py-6">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#1F2937]/60">
            <span>Digital Cow Dung Bank · Sustainable Circular Biomass Network</span>
            <div className="flex items-center gap-5">
              <button
                type="button"
                onClick={() => navigate('home')}
                className="hover:text-[#1B4332] transition-colors cursor-pointer"
              >
                Home
              </button>
              <button
                type="button"
                onClick={() => navigate('portal')}
                className="hover:text-[#1B4332] transition-colors cursor-pointer"
              >
                Farmer Portal
              </button>
              <button
                type="button"
                onClick={() => navigate('admin')}
                className="hover:text-[#1B4332] transition-colors cursor-pointer"
              >
                Admin
              </button>
            </div>
          </div>
        </footer>
      </div>
    </ErrorBoundary>
  );
}

import "./console.css";
import HoloMosaic from "./HoloMosaic.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AlertTriangle, ArrowDownToLine, Bell, BellRing, Camera, Check, ChevronDown, Download, Smartphone,
  ChevronRight, CircleUserRound, Clock3, DoorOpen, LayoutDashboard, LoaderCircle,
  LogOut, MapPin, Menu, Plus, RadioTower, RefreshCw, ShieldCheck, Shield,
  Users, Video, X, CalendarDays
} from "lucide-react";
import { api, apiBlob, clearApiKey, downloadAttendanceCsv } from "./api.js";
import { decodeVapidPublicKey, findNewIncidents, formatIncidentNotification, shouldUseForegroundPolling } from "./device-alerts.js";
import { buildIncidentReportHtml } from "./incident-report.js";
import { incidentEvidencePath } from "./incident-evidence.js";
import { finishGoogleRedirect, getCurrentUser, getMemberships, setupInitialAccount, startGoogleSignIn, signOutGoogle } from "./auth.js";
import { describeSetupError, validateAccountSetup } from "./account-setup-validation.js";

const navigation = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "cameras", label: "Cameras & zones", icon: Camera },
  { id: "incidents", label: "Security incidents", icon: Shield },
  { id: "staff", label: "Staff & enrollment", icon: Users },
  { id: "attendance", label: "Attendance", icon: Clock3 },
  { id: "sites", label: "Sites & shifts", icon: MapPin },
  { id: "escalation", label: "Mobile alerts", icon: Smartphone }
];

function errorMessage(error) {
  return error instanceof Error ? error.message : "An unexpected error occurred";
}

function MobileDeviceControls() {
  const [permission, setPermission] = useState(() => ("Notification" in window ? Notification.permission : "unsupported"));
  const [alertsEnabled, setAlertsEnabled] = useState(() => localStorage.getItem("melyqraGuard.deviceAlerts") === "enabled" && permission === "granted");
  const [installPrompt, setInstallPrompt] = useState(null);
  const [standalone, setStandalone] = useState(() => window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true);
  const seenIds = useRef(new Set());
  const primed = useRef(false);

  useEffect(() => {
    const onInstall = (event) => { event.preventDefault(); setInstallPrompt(event); };
    const onInstalled = () => { setStandalone(true); setInstallPrompt(null); };
    window.addEventListener("beforeinstallprompt", onInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  useEffect(() => {
    if (!alertsEnabled || permission !== "granted") return undefined;
    let active = true;
    const poll = async () => {
      // Background Web Push is authoritative when this device is registered.
      // Reset priming so removing the subscription later does not replay
      // incidents that arrived while server-side push was enabled.
      if (!shouldUseForegroundPolling(localStorage.getItem("melyqraGuard.pushSubscriptionId"))) {
        primed.current = false;
        return;
      }
      try {
        const incidents = await api("/api/v1/incidents?status=open&limit=50");
        if (!active) return;
        if (!shouldUseForegroundPolling(localStorage.getItem("melyqraGuard.pushSubscriptionId"))) {
          primed.current = false;
          return;
        }
        if (!primed.current) {
          incidents.forEach((incident) => seenIds.current.add(incident.id));
          primed.current = true;
          return;
        }
        const fresh = findNewIncidents(incidents, seenIds.current);
        fresh.forEach((incident) => seenIds.current.add(incident.id));
        if (!fresh.length) return;
        const registration = await navigator.serviceWorker?.getRegistration();
        for (const incident of fresh) {
          const notification = formatIncidentNotification(incident);
          const options = {
            body: notification.body,
            icon: "/icons/192.png",
            badge: "/icons/192.png",
            tag: notification.tag,
            renotify: true,
            data: { url: "/app?page=incidents" },
            requireInteraction: incident.severity === "critical"
          };
          if (registration) await registration.showNotification(notification.title, options);
          else if ("Notification" in window) new Notification(notification.title, options);
        }
      } catch (error) {
        console.warn("Melyqra Guard device alert polling failed", error);
      }
    };
    poll();
    const timer = window.setInterval(poll, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [alertsEnabled, permission]);

  async function enableAlerts() {
    if (!("Notification" in window)) return;
    const result = await Notification.requestPermission();
    setPermission(result);
    if (result === "granted") {
      localStorage.setItem("melyqraGuard.deviceAlerts", "enabled");
      setAlertsEnabled(true);
    }
  }

  async function installApp() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }

  return <div className="device-controls">
    <button className={alertsEnabled ? "device-control enabled" : "device-control"} onClick={enableAlerts} title={alertsEnabled ? "Device alerts enabled" : "Enable device alerts"} aria-label={alertsEnabled ? "Device alerts enabled" : "Enable device alerts"}>
      {alertsEnabled ? <BellRing size={16}/> : <Bell size={16}/>}<span>{alertsEnabled ? "Alerts on" : "Enable alerts"}</span>
    </button>
    {installPrompt && !standalone && <button className="device-control install-control" onClick={installApp} title="Install Melyqra Guard mobile app"><Download size={15}/><span>Install app</span></button>}
    {standalone && <span className="installed-label"><Smartphone size={14}/> App installed</span>}
    {permission === "denied" && <span className="permission-hint" title="Allow notifications in your browser settings">Notifications blocked</span>}
  </div>;
}

function MobileAlertsPage() {
  const [sites, setSites] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [pushConfig, setPushConfig] = useState({ enabled: false, public_key: null });
  const [siteId, setSiteId] = useState("");
  const [contactId, setContactId] = useState("");
  const [registered, setRegistered] = useState(() => Boolean(localStorage.getItem("melyqraGuard.pushSubscriptionId")));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [contactForm, setContactForm] = useState({ display_name: "", role_name: "Site operator", phone_e164: "", email: "", sequence_order: 1, notify_push: true, notify_email: false, notify_whatsapp: false });

  useEffect(() => {
    let active = true;
    Promise.all([api("/api/v1/sites"), api("/api/v1/push/config")])
      .then(([locations, config]) => {
        if (!active) return;
        setSites(locations);
        setPushConfig(config);
        setSiteId(locations[0]?.id || "");
      })
      .catch((err) => setError(errorMessage(err)));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!siteId) { setContacts([]); setContactId(""); return; }
    let active = true;
    api(`/api/v1/escalation/contacts?site_id=${encodeURIComponent(siteId)}`)
      .then((items) => {
        if (!active) return;
        setContacts(items);
        setContactId(items.find((item) => item.enabled)?.id || "");
      })
      .catch((err) => { if (active) setError(errorMessage(err)); });
    return () => { active = false; };
  }, [siteId]);

  async function createContact(event) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      const contact = await api("/api/v1/escalation/contacts", {
        method: "POST",
        body: JSON.stringify({
          ...contactForm,
          site_id: siteId,
          phone_e164: contactForm.phone_e164.trim() || null,
          email: contactForm.email.trim() || null,
          voip_target: null,
          sequence_order: Number(contactForm.sequence_order)
        })
      });
      const refreshed = await api(`/api/v1/escalation/contacts?site_id=${encodeURIComponent(siteId)}`);
      setContacts(refreshed);
      setContactId(contact.id);
      setMessage("Escalation contact saved. You can now register this device to receive its alerts.");
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }

  async function registerDevice() {
    setBusy(true); setError(""); setMessage("");
    try {
      if (!pushConfig.enabled || !pushConfig.public_key) throw new Error("Background push is not configured on the server yet.");
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        throw new Error("This browser does not support installed-app push notifications. Use a current Android Chrome or iPhone Safari version.");
      }
      if (!siteId || !contactId) throw new Error("Choose a site and an enabled escalation contact first.");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Notification permission was not granted.");
      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeVapidPublicKey(pushConfig.public_key)
        });
      }
      const saved = await api("/api/v1/push-subscriptions", {
        method: "POST",
        body: JSON.stringify({ site_id: siteId, contact_id: contactId, ...subscription.toJSON() })
      });
      localStorage.setItem("melyqraGuard.pushSubscriptionId", saved.id);
      localStorage.setItem("melyqraGuard.deviceAlerts", "enabled");
      setRegistered(true);
      setMessage("This device is registered. New incidents can now reach it when the app is closed, subject to the browser and push service being online.");
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }

  async function removeDevice() {
    setBusy(true); setError(""); setMessage("");
    try {
      const id = localStorage.getItem("melyqraGuard.pushSubscriptionId");
      if (id) await api(`/api/v1/push-subscriptions/${id}`, { method: "DELETE" });
      const registration = await navigator.serviceWorker?.getRegistration();
      const subscription = await registration?.pushManager?.getSubscription();
      if (subscription) await subscription.unsubscribe();
      localStorage.removeItem("melyqraGuard.pushSubscriptionId");
      setRegistered(false);
      setMessage("This device has been unsubscribed from background alerts.");
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }

  return <>
    <PageHeading eyebrow="SMARTPREMISES MOBILE" title="Mobile alerts & response" description="Register this device for server-delivered incident notifications, even when the app is not open."/>
    <ErrorBox error={error}/>{message && <div className="alert success"><Check size={16}/>{message}</div>}
    <div className="content-grid">
      <section className="panel">
        <div className="panel-head"><div><h2>Register this device</h2><p>Choose the site and the operator who should receive its security alerts.</p></div><Smartphone size={20}/></div>
        <div className="stack-form">
          <label>Site<select value={siteId} onChange={(event) => setSiteId(event.target.value)} disabled={!sites.length}>
            {sites.map((site) => <option value={site.id} key={site.id}>{site.name}</option>)}
          </select></label>
          <label>Alert recipient<select value={contactId} onChange={(event) => setContactId(event.target.value)} disabled={!contacts.length}>
            <option value="">Select an escalation contact</option>
            {contacts.filter((item) => item.enabled).map((item) => <option value={item.id} key={item.id}>{item.display_name} · {item.role_name}</option>)}
          </select></label>
          {!contacts.length && siteId && <div className="notice compact"><AlertTriangle size={17}/><span>No escalation contacts are configured for this site. Add the first recipient below.</span></div>}
          <div className="inline-actions">
            <button className="btn primary" onClick={registerDevice} disabled={busy || !pushConfig.enabled || !siteId || !contactId}>
              {busy ? <LoaderCircle size={15} className="spin"/> : <BellRing size={15}/>} Register background alerts
            </button>
            {registered && <button className="btn secondary" onClick={removeDevice} disabled={busy}>Remove this device</button>}
          </div>
          {!pushConfig.enabled && <p className="fine-print">The API has not published its VAPID public key yet. Configure the VAPID key pair and restart the API before registering devices.</p>}
        </div>
      </section>
      <section className="panel">
        <div className="panel-head"><div><h2>Add an escalation contact</h2><p>Push notifications are delivered to devices registered for this contact.</p></div><Users size={20}/></div>
        <form className="stack-form" onSubmit={createContact}>
          <label>Contact name<input value={contactForm.display_name} onChange={(event) => setContactForm({...contactForm, display_name: event.target.value})} required maxLength={120}/></label>
          <div className="form-row">
            <label>Role<input value={contactForm.role_name} onChange={(event) => setContactForm({...contactForm, role_name: event.target.value})} required maxLength={80}/></label>
            <label>Escalation order<input type="number" min="1" max="20" value={contactForm.sequence_order} onChange={(event) => setContactForm({...contactForm, sequence_order: event.target.value})} required/></label>
          </div>
          <label>Phone (international format)<input value={contactForm.phone_e164} onChange={(event) => setContactForm({...contactForm, phone_e164: event.target.value})} placeholder="+2547..."/></label>
          <label>Email<input type="email" value={contactForm.email} onChange={(event) => setContactForm({...contactForm, email: event.target.value})} placeholder="operator@example.com"/></label>
          <div className="alert-preferences">
            <label><input type="checkbox" checked={contactForm.notify_push} onChange={(event) => setContactForm({...contactForm, notify_push: event.target.checked})}/> Push notifications</label>
            <label><input type="checkbox" checked={contactForm.notify_email} onChange={(event) => setContactForm({...contactForm, notify_email: event.target.checked})}/> Email alerts</label>
            <label><input type="checkbox" checked={contactForm.notify_whatsapp} onChange={(event) => setContactForm({...contactForm, notify_whatsapp: event.target.checked})}/> WhatsApp alerts</label>
          </div>
          <button className="btn secondary" disabled={busy || !siteId || !contactForm.display_name.trim() || (contactForm.notify_email && !contactForm.email.trim()) || (contactForm.notify_whatsapp && !contactForm.phone_e164.trim())}>Save escalation contact</button>
        </form>
      </section>
      <section className="panel">
        <div className="panel-head"><div><h2>Alert delivery status</h2><p>Delivery readiness for this browser</p></div><BellRing size={20}/></div>
        <div className="device-status-row"><span className="status-dot"/><div><b>In-app incident polling</b><small>Fallback while the dashboard is open and connected.</small></div><Status value="available"/></div>
        <div className={pushConfig.enabled ? "device-status-row" : "device-status-row pending"}><span className="status-dot"/><div><b>Server-side background push</b><small>{registered ? "A device subscription is saved for the selected recipient." : "Requires VAPID keys, notification permission and a registered device subscription."}</small></div><Status value={registered ? "registered" : pushConfig.enabled ? "ready to register" : "not configured"}/></div>
        <div className="notice compact"><ShieldCheck size={17}/><span>Incidents remain open until an authorized operator acknowledges or resolves them. Push services confirm acceptance, not that a person has read or acted on an alert.</span></div>
      </section>
    </div>
  </>;
}

function Shell({ page, setPage, onLogout, children }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileOpen ? "open" : ""}`}>
        <div className="brand">
          <img className="brand-console-logo" src="/icons/melyqra-guard.svg" alt="" />
          <div><strong>Melyqra Guard</strong><span>AI CONTROL ROOM</span></div>
          <button className="icon-button mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X size={19}/></button>
        </div>
        <div className="sidebar-section">WORKSPACE</div>
        <nav>
          {navigation.map((item) => {
            const Icon = item.icon;
            return <button key={item.id} className={`nav-item ${page === item.id ? "active" : ""}`} onClick={() => {setPage(item.id); setMobileOpen(false);}}>
              <Icon size={17}/><span>{item.label}</span>{page === item.id && <span className="nav-indicator"/>}
            </button>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="system-status"><span className="status-dot"/> API connected</div>
          <a className="nav-item legal-nav-link" href="/legal-notice" target="_blank" rel="noreferrer"><ShieldCheck size={17}/> Legal notice</a>
          <button className="nav-item logout" onClick={onLogout}><LogOut size={17}/> Sign out</button>
          <div className="sidebar-footer">MELYQRA TECH <span>Â·</span> MELYQRA GUARD</div>
        </div>
      </aside>
      {mobileOpen && <button className="mobile-scrim" onClick={() => setMobileOpen(false)} aria-label="Close navigation"/>}
      <main className="main-area">
        <header className="topbar">
          <button className="icon-button mobile-menu" onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu size={20}/></button>
          <div className="breadcrumb">Melyqra Guard <ChevronRight size={14}/> <strong>{navigation.find((n) => n.id === page)?.label}</strong></div>
          <div className="topbar-right"><span className="live-pill"><span className="status-dot"/> LIVE SYSTEM</span><MobileDeviceControls/><div className="avatar"><CircleUserRound size={19}/></div></div>
        </header>
        <div className="page-content">{children}</div>
      </main>
    </div>
  );
}

function PageHeading({ eyebrow, title, description, action }) {
  return <div className="page-heading"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1>{description && <p className="muted">{description}</p>}</div>{action}</div>;
}

function Loading({ label = "Loading dataâ€¦" }) {
  return <div className="loading"><LoaderCircle size={18} className="spin"/>{label}</div>;
}

function ErrorBox({ error }) {
  return error ? <div className="alert error"><AlertTriangle size={16}/>{errorMessage(error)}</div> : null;
}

function Metric({ label, value, hint, icon: Icon, tone = "blue" }) {
  return <div className="metric-card"><div className={`metric-icon ${tone}`}><Icon size={19}/></div><div className="metric-label">{label}</div><div className="metric-value">{value}</div><div className="metric-hint">{hint}</div></div>;
}

function Overview({ goTo }) {
  const [data, setData] = useState({sites:[], cameras:[], staff:[], incidents:[], attendance:[]});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const refresh = async () => {
    setLoading(true); setError("");
    try {
      const [sites, cameras, staff, incidents, attendance] = await Promise.all([
        api("/api/v1/sites"), api("/api/v1/cameras"), api("/api/v1/staff"),
        api("/api/v1/incidents?limit=8"), api("/api/v1/attendance")
      ]);
      setData({sites,cameras,staff,incidents,attendance});
    } catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  };
  useEffect(() => { refresh(); }, []);
  const openIncidents = data.incidents.filter((item) => item.status === "open");
  const today = new Date().toISOString().slice(0,10);
  const attendanceToday = data.attendance.filter((item) => item.local_work_date === today);
  return <>
    <PageHeading eyebrow="OPERATIONS SNAPSHOT" title="Good to see you." description="A live overview of your monitored sites, cameras, security events and workforce." action={<button className="btn secondary" onClick={refresh}><RefreshCw size={15}/> Refresh</button>}/>
    <ErrorBox error={error}/>
    {loading ? <Loading/> : <>
      <div className="metric-grid">
        <Metric label="Monitored sites" value={data.sites.length} hint="Active tenant locations" icon={MapPin}/>
        <Metric label="Configured cameras" value={data.cameras.length} hint={`${data.cameras.filter(c=>c.enabled).length} enabled`} icon={Video} tone="cyan"/>
        <Metric label="Open incidents" value={openIncidents.length} hint="Awaiting review" icon={AlertTriangle} tone={openIncidents.length ? "red" : "green"}/>
        <Metric label="Staff enrolled" value={data.staff.length} hint="Employee records" icon={Users} tone="purple"/>
      </div>
      <div className="content-grid">
        <section className="panel">
          <div className="panel-head"><div><h2>Recent security incidents</h2><p>Latest events across your sites</p></div><button className="text-button" onClick={()=>goTo("incidents")}>View all <ChevronRight size={14}/></button></div>
          {data.incidents.length ? <div className="table-wrap"><table><thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Detected</th></tr></thead><tbody>
            {data.incidents.slice(0,6).map((incident)=><tr key={incident.id}><td><strong>{incident.event_type.replaceAll("_"," ")}</strong><small>{incident.description}</small></td><td><Severity value={incident.severity}/></td><td><Status value={incident.status}/></td><td className="nowrap">{new Date(incident.detected_at).toLocaleString()}</td></tr>)}
          </tbody></table></div> : <Empty icon={ShieldCheck} title="No incidents recorded" text="Security events will appear here when your edge node reports a zone or tripwire event."/>}
        </section>
        <section className="panel quick-panel">
          <div className="panel-head"><div><h2>Quick actions</h2><p>Common control-room tasks</p></div></div>
          <button className="quick-action" onClick={()=>goTo("cameras")}><span className="quick-icon"><Camera size={17}/></span><span><b>Configure cameras</b><small>Add RTSP streams and detection zones</small></span><ChevronRight size={16}/></button>
          <button className="quick-action" onClick={()=>goTo("staff")}><span className="quick-icon violet"><Users size={17}/></span><span><b>Enroll staff</b><small>Record consent and capture face templates</small></span><ChevronRight size={16}/></button>
          <button className="quick-action" onClick={()=>goTo("escalation")}><span className="quick-icon amber"><RadioTower size={17}/></span><span><b>Escalation contacts</b><small>Set the call sequence and quiet hours</small></span><ChevronRight size={16}/></button>
          <button className="quick-action" onClick={()=>goTo("attendance")}><span className="quick-icon green"><ArrowDownToLine size={17}/></span><span><b>Export attendance</b><small>Download payroll-ready CSV reports</small></span><ChevronRight size={16}/></button>
        </section>
      </div>
      <section className="panel">
        <div className="panel-head"><div><h2>Site readiness</h2><p>Configured locations and their camera coverage</p></div><button className="text-button" onClick={()=>goTo("sites")}>Manage sites <ChevronRight size={14}/></button></div>
        {data.sites.length ? <div className="site-grid">{data.sites.map(site=><div className="site-card" key={site.id}><div className="site-title"><span className="site-pin"><MapPin size={16}/></span><strong>{site.name}</strong><Status value={site.is_closed ? "closed" : "open"}/></div><p>{site.timezone}</p><div className="site-meta"><span>{data.cameras.filter(camera=>camera.site_id===site.id).length} cameras</span><span>{data.staff.filter(person=>person.active).length} staff records</span></div></div>)}</div> : <Empty icon={MapPin} title="No sites configured" text="Create your first site to begin adding cameras and staff."/>}
      </section>
      <div className="notice"><ShieldCheck size={18}/><div><strong>Biometric safety rule</strong><span>Face attendance is advisory. Missing liveness checks, uncertain similarity scores and disputed records are routed to manager review.</span></div></div>
    </>}
  </>;
}

function Severity({value}) {
  return <span className={`severity ${(value||"low").toLowerCase()}`}>{value}</span>;
}
function Status({value}) {
  const v = (value||"").toLowerCase();
  return <span className={`status-tag ${v}`}>{value?.replaceAll("_"," ")}</span>;
}
function Empty({icon:Icon,title,text,action}) {
  return <div className="empty"><div className="empty-icon"><Icon size={22}/></div><strong>{title}</strong><p>{text}</p>{action}</div>;
}

function CameraPage() {
  const [cameras,setCameras]=useState([]);
  const [sites,setSites]=useState([]);
  const [zones,setZones]=useState([]);
  const [selected,setSelected]=useState(null);
  const [showAdd,setShowAdd]=useState(false);
  const [showZone,setShowZone]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const refresh=async()=>{
    setLoading(true);setError("");
    try { const [c,s,z]=await Promise.all([api("/api/v1/cameras"),api("/api/v1/sites"),api("/api/v1/zones")]); setCameras(c);setSites(s);setZones(z); if(!selected&&c.length)setSelected(c[0].id); }
    catch(e){setError(errorMessage(e));}finally{setLoading(false);}
  };
  useEffect(()=>{refresh();},[]);
  const current=cameras.find(c=>c.id===selected);
  const selectedZones=zones.filter(z=>z.camera_id===selected);
  return <>
    <PageHeading eyebrow="VIDEO INFRASTRUCTURE" title="Cameras & zones" description="Connect existing IP cameras and create virtual restricted areas or tripwires." action={<button className="btn primary" onClick={()=>setShowAdd(true)}><Plus size={16}/> Add camera</button>}/>
    <ErrorBox error={error}/>
    {loading?<Loading/>:<div className="camera-layout">
      <section className="panel camera-list"><div className="panel-head"><div><h2>Camera inventory</h2><p>{cameras.length} configured streams</p></div><button className="icon-button" onClick={refresh} aria-label="Refresh"><RefreshCw size={16}/></button></div>
        {cameras.map(camera=><button key={camera.id} className={`camera-row ${selected===camera.id?"selected":""}`} onClick={()=>setSelected(camera.id)}>
          <span className="camera-thumb"><Video size={18}/></span><span className="camera-row-info"><b>{camera.name}</b><small>{camera.location_label||"No location"} Â· {camera.sample_fps} FPS</small></span><Status value={camera.enabled?"enabled":"disabled"}/><ChevronRight size={15}/>
        </button>)}
        {!cameras.length&&<Empty icon={Camera} title="No cameras yet" text="Add an RTSP URL for your existing IP camera or NVR."/>}
      </section>
      <section className="panel camera-detail">
        {current?<><div className="panel-head"><div><p className="eyebrow">SELECTED CAMERA</p><h2>{current.name}</h2><p>{current.location_label||"Location not set"} Â· {current.sample_fps} frames per second</p></div><button className="btn secondary" onClick={()=>setShowZone(true)}><Plus size={15}/> Add zone</button></div>
          <div className="camera-preview"><div className="preview-grid"/><div className="preview-overlay"><Video size={27}/><b>RTSP stream configured</b><span>Live preview is available from the edge node when the stream is connected.</span></div><div className="preview-label"><span className="status-dot"/> STREAM CONFIGURED</div></div>
          <div className="detail-stats"><div><small>Sampling rate</small><b>{current.sample_fps} FPS</b></div><div><small>Zone rules</small><b>{selectedZones.length}</b></div><div><small>Attendance mode</small><b>{current.attendance_camera?"Enabled":"Disabled"}</b></div></div>
          <div className="panel-head zones-head"><div><h3>Detection zones</h3><p>Virtual polygons and directional tripwires</p></div></div>
          {selectedZones.length?<div className="zone-list">{selectedZones.map(zone=><div className="zone-row" key={zone.id}><span className="zone-shape"><MapPin size={16}/></span><div><b>{zone.name}</b><small>{zone.kind.replaceAll("_"," ")} Â· {zone.cooldown_seconds}s cooldown</small></div><Severity value={zone.severity}/><Status value={zone.enabled?"enabled":"disabled"}/></div>)}</div>:<Empty icon={MapPin} title="No zones configured" text="Add a polygon or tripwire to define where the analytics engine should react." action={<button className="btn secondary" onClick={()=>setShowZone(true)}>Create first zone</button>}/>}
        </>:<Empty icon={Video} title="Select a camera" text="Choose a stream from the inventory or add your first camera."/>}
      </section>
    </div>}
    {showAdd&&<CameraModal sites={sites} onClose={()=>setShowAdd(false)} onSaved={()=>{setShowAdd(false);refresh();}}/>}
    {showZone&&current&&<ZoneDrawer camera={current} onClose={()=>setShowZone(false)} onSaved={()=>{setShowZone(false);refresh();}}/>}
  </>;
}

function CameraModal({sites,onClose,onSaved}) {
  const [form,setForm]=useState({site_id:sites[0]?.id||"",name:"",location_label:"",rtsp_url:"",sample_fps:2,attendance_camera:false});
  const [busy,setBusy]=useState(false);const [error,setError]=useState("");
  const change=(key,value)=>setForm(old=>({...old,[key]:value}));
  async function submit(e){e.preventDefault();setBusy(true);setError("");try{await api("/api/v1/cameras",{method:"POST",body:JSON.stringify({...form,sample_fps:Number(form.sample_fps)})});onSaved();}catch(err){setError(errorMessage(err));}finally{setBusy(false);}}
  return <Modal title="Add a camera stream" onClose={onClose}><form className="stack-form" onSubmit={submit}>
    <label>Site<select value={form.site_id} onChange={e=>change("site_id",e.target.value)} required>{sites.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
    <label>Camera name<input value={form.name} onChange={e=>change("name",e.target.value)} placeholder="Main gate camera" required/></label>
    <label>Location label<input value={form.location_label} onChange={e=>change("location_label",e.target.value)} placeholder="North entrance"/></label>
    <label>RTSP URL<input type="password" value={form.rtsp_url} onChange={e=>change("rtsp_url",e.target.value)} placeholder="rtsp://username:password@camera/stream" required/><small className="field-help">The API encrypts this URL before storing it. It is never returned to the dashboard.</small></label>
    <label>Frame sampling<select value={form.sample_fps} onChange={e=>change("sample_fps",e.target.value)}><option value="2">2 FPS Â· Recommended</option><option value="3">3 FPS</option><option value="4">4 FPS</option><option value="5">5 FPS Â· Highest</option></select></label>
    <label className="checkbox-line"><input type="checkbox" checked={form.attendance_camera} onChange={e=>change("attendance_camera",e.target.checked)}/> Use this camera for staff attendance</label>
    <ErrorBox error={error}/><div className="modal-actions"><button type="button" className="btn secondary" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy||!sites.length}>{busy?<LoaderCircle size={15} className="spin"/>:"Save camera"}</button></div>
  </form></Modal>;
}

function ZoneDrawer({camera,onClose,onSaved}) {
  const [points,setPoints]=useState([]);
  const [form,setForm]=useState({name:"",kind:"restricted",severity:"high",cooldown_seconds:300,armed_only:true});
  const [busy,setBusy]=useState(false);const [error,setError]=useState("");
  const isTripwire=form.kind==="tripwire";
  function addPoint(event){const bounds=event.currentTarget.getBoundingClientRect();const point={x:Number(((event.clientX-bounds.left)/bounds.width).toFixed(4)),y:Number(((event.clientY-bounds.top)/bounds.height).toFixed(4))};setPoints(old=>isTripwire&&old.length>=2?[point]:[...old,point]);}
  async function submit(e){e.preventDefault();setError("");setBusy(true);try{
    await api("/api/v1/zones",{method:"POST",body:JSON.stringify({site_id:camera.site_id,camera_id:camera.id,name:form.name,kind:form.kind,polygon:isTripwire?[]:points,tripwire:isTripwire?points:null,severity:form.severity,cooldown_seconds:Number(form.cooldown_seconds),armed_only:form.armed_only})});onSaved();
  }catch(err){setError(errorMessage(err));}finally{setBusy(false);}}
  const ready=isTripwire?points.length===2:points.length>=3;
  return <div className="drawer-scrim" onClick={onClose}><aside className="drawer" onClick={e=>e.stopPropagation()}><div className="drawer-head"><div><p className="eyebrow">ZONE EDITOR</p><h2>New detection zone</h2><p>{camera.name}</p></div><button className="icon-button" onClick={onClose}><X size={18}/></button></div>
    <form className="stack-form" onSubmit={submit}>
      <label>Zone name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Restricted storage entrance" required/></label>
      <label>Detection rule<select value={form.kind} onChange={e=>{setForm({...form,kind:e.target.value});setPoints([]);}}><option value="restricted">Restricted polygon</option><option value="tripwire">Tripwire crossing</option><option value="attendance_entry">Attendance entry</option><option value="attendance_exit">Attendance exit</option></select></label>
      {form.kind==="attendance_entry"||form.kind==="attendance_exit"?<div className="notice compact"><Clock3 size={17}/><span>Attendance zones define a doorway marker. Face matching and shift rules are configured in Staff & Attendance.</span></div>:<><div className="field-title">Draw {isTripwire?"a 2-point tripwire":"a polygon"} <span>{points.length} point{points.length===1?"":"s"}</span></div>
        <div className="zone-canvas"><svg viewBox="0 0 100 100" preserveAspectRatio="none" onClick={addPoint} role="button" aria-label="Click to place zone points">
          <defs><pattern id="zonegrid" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M 10 0 L 0 0 0 10" fill="none" stroke="rgba(160,190,220,.16)" strokeWidth=".35"/></pattern></defs><rect width="100" height="100" fill="url(#zonegrid)"/>
          {points.length>1&&<polyline points={points.map(p=>`${p.x*100},${p.y*100}`).join(" ")} fill={isTripwire?"none":"rgba(55,190,164,.16)"} stroke="#51d6b4" strokeWidth="1.2" strokeDasharray={isTripwire?"3 2":"none"}/>}
          {points.map((p,i)=><g key={i}><circle cx={p.x*100} cy={p.y*100} r="1.8" fill="#51d6b4"/><text x={p.x*100+2.5} y={p.y*100-2.5} fill="#e7fff8" fontSize="4">{i+1}</text></g>)}
        </svg><div className="canvas-hint">Click to place normalized points Â· {isTripwire?"2 points required":"3 or more points required"}</div></div>
        <div className="inline-actions"><button type="button" className="text-button" onClick={()=>setPoints([])}>Clear points</button><span>{ready?"Geometry ready":"Add more points to continue"}</span></div></>}
      <label>Severity<select value={form.severity} onChange={e=>setForm({...form,severity:e.target.value})}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></label>
      <label>Cooldown (seconds)<input type="number" min="1" max="86400" value={form.cooldown_seconds} onChange={e=>setForm({...form,cooldown_seconds:e.target.value})}/></label>
      <label className="checkbox-line"><input type="checkbox" checked={form.armed_only} onChange={e=>setForm({...form,armed_only:e.target.checked})}/> Armed / quiet-hours only</label>
      <ErrorBox error={error}/><div className="drawer-actions"><button type="button" className="btn secondary" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy||!form.name.trim()||((form.kind==="restricted"||isTripwire)&&!ready)}>{busy?<LoaderCircle size={15} className="spin"/>:"Save zone"}</button></div>
    </form>
  </aside></div>;
}

function StaffPage() {
  const [staff,setStaff]=useState([]);const [sites,setSites]=useState([]);const [shifts,setShifts]=useState([]);
  const [form,setForm]=useState({site_id:"",shift_id:"",employee_code:"",full_name:"",department:"",email:"",phone:"",consent_granted:false});
  const [selected,setSelected]=useState("");const [image,setImage]=useState(null);const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");
  async function refresh(){const [people,locations]=await Promise.all([api("/api/v1/staff"),api("/api/v1/sites")]);setStaff(people);setSites(locations);if(!form.site_id&&locations[0])setForm(v=>({...v,site_id:locations[0].id}));}
  useEffect(()=>{refresh().catch(e=>setError(errorMessage(e)));},[]);
  useEffect(()=>{if(form.site_id)api(`/api/v1/shifts?site_id=${form.site_id}`).then(setShifts).catch(()=>setShifts([]));},[form.site_id]);
  async function addStaff(e){e.preventDefault();setBusy(true);setError("");setMessage("");try{const person=await api("/api/v1/staff",{method:"POST",body:JSON.stringify({...form,shift_id:form.shift_id||null})});setSelected(person.id);setMessage("Employee created. Face enrollment is available only when biometric consent is recorded.");await refresh();}catch(err){setError(errorMessage(err));}finally{setBusy(false);}}
  async function enroll(e){e.preventDefault();if(!image||!selected)return;setBusy(true);setError("");setMessage("");try{const imageBase64=await fileToBase64(image);await api(`/api/v1/staff/${selected}/face`,{method:"POST",body:JSON.stringify({image_base64:imageBase64,model_id:"licensed-custom-512d"})});setMessage("Face template enrolled. The vector is stored in pgvector; the image is not retained by this enrollment endpoint.");setImage(null);}catch(err){setError(errorMessage(err));}finally{setBusy(false);}}
  return <>
    <PageHeading eyebrow="PEOPLE OPERATIONS" title="Staff & biometric enrollment" description="Manage employee records, consent status and secure 512-dimensional face templates."/>
    <ErrorBox error={error}/>{message&&<div className="alert success"><Check size={16}/>{message}</div>}
    <div className="content-grid staff-grid">
      <section className="panel"><div className="panel-head"><div><h2>New employee</h2><p>Consent must be recorded before face enrollment.</p></div></div>
        <form className="stack-form" onSubmit={addStaff}>
          <div className="form-row"><label>Site<select value={form.site_id} onChange={e=>setForm({...form,site_id:e.target.value,shift_id:""})} required>{sites.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label><label>Shift<select value={form.shift_id} onChange={e=>setForm({...form,shift_id:e.target.value})}><option value="">Default shift policy</option>{shifts.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label></div>
          <div className="form-row"><label>Employee code<input value={form.employee_code} onChange={e=>setForm({...form,employee_code:e.target.value})} required/></label><label>Full name<input value={form.full_name} onChange={e=>setForm({...form,full_name:e.target.value})} required/></label></div>
          <label>Department<input value={form.department} onChange={e=>setForm({...form,department:e.target.value})}/></label>
          <div className="form-row"><label>Email<input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label><label>Phone<input value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label></div>
          <label className="checkbox-line consent-check"><input type="checkbox" checked={form.consent_granted} onChange={e=>setForm({...form,consent_granted:e.target.checked})}/> I have recorded the employee's informed biometric consent and provided the privacy notice.</label>
          <p className="fine-print">Only record consent when the employee has actually received the notice and agreed. Provide a non-biometric attendance alternative and a withdrawal process.</p>
          <button className="btn primary" disabled={busy||!sites.length}>{busy?<LoaderCircle size={15} className="spin"/>:<Plus size={15}/>} Create employee</button>
        </form>
      </section>
      <section className="panel"><div className="panel-head"><div><h2>Enroll face template</h2><p>Upload a clear, front-facing image for model extraction.</p></div></div>
        {staff.length?<form className="stack-form" onSubmit={enroll}>
          <label>Employee<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Select employee</option>{staff.filter(p=>p.active && p.consent_granted).map(p=><option value={p.id} key={p.id}>{p.full_name} Â· {p.employee_code}</option>)}</select></label>
          <label>Enrollment image<input type="file" accept="image/jpeg,image/png" capture="user" onChange={e=>setImage(e.target.files?.[0]||null)}/></label>
          <div className="notice compact"><ShieldCheck size={16}/><span>Only the normalized embedding is stored. Enrollment requires the licensed local model pack and active consent.</span></div>
          <button className="btn secondary" disabled={busy||!selected||!image}>{busy?<LoaderCircle size={15} className="spin"/>:"Extract and save face template"}</button>
        </form>:<Empty icon={Users} title="Create an employee first" text="New staff records will appear in this enrollment form."/>}
      </section>
    </div>
    <section className="panel"><div className="panel-head"><div><h2>Employee directory</h2><p>{staff.length} employee records</p></div></div>
      {staff.length?<div className="table-wrap"><table><thead><tr><th>Employee</th><th>Code</th><th>Department</th><th>Consent</th><th>Face template</th><th>Status</th><th>Actions</th></tr></thead><tbody>{staff.map(p=><tr key={p.id}><td><strong>{p.full_name}</strong><small>{p.email||p.phone||"No contact details"}</small></td><td>{p.employee_code}</td><td>{p.department||"â€”"}</td><td><Status value={p.consent_granted?"recorded":"not recorded"}/></td><td><Status value={p.has_face_template?"enrolled":"not enrolled"}/></td><td><Status value={p.active?"active":"exited"}/></td><td><button className="text-button" onClick={async()=>{if(!window.confirm(`Mark ${p.full_name} as exited and purge face templates?`))return;try{await api(`/api/v1/staff/${p.id}/exit`,{method:"POST"});await refresh();}catch(e){setError(errorMessage(e));}}}>Exit staff</button></td></tr>)}</tbody></table></div>:<Empty icon={Users} title="No employees" text="Add staff members to begin managing attendance."/>}
    </section>
  </>;
}

function fileToBase64(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=reject;reader.readAsDataURL(file);});}

function AttendancePage() {
  const [rows,setRows]=useState([]);const [loading,setLoading]=useState(true);const [error,setError]=useState("");const [start,setStart]=useState(new Date().toISOString().slice(0,10));const [end,setEnd]=useState(new Date().toISOString().slice(0,10));
  async function refresh(){setLoading(true);setError("");try{const query=new URLSearchParams();if(start)query.set("start_date",start);if(end)query.set("end_date",end);setRows(await api(`/api/v1/attendance?${query}`));}catch(e){setError(errorMessage(e));}finally{setLoading(false);}}
  useEffect(()=>{refresh();},[]);
  async function exportCsv(){try{const blob=await downloadAttendanceCsv({start_date:start,end_date:end});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="smartpremises-attendance.csv";a.click();URL.revokeObjectURL(url);}catch(e){setError(errorMessage(e));}}
  async function reviewAttendance(row, decision){
    const fallback=decision==="manual_override"?"Identity verified through the approved non-biometric review process.":"";
    const note=window.prompt("Record the manager review reason:",fallback);
    if(!note||!note.trim())return;
    try{
      await api(`/api/v1/attendance/${row.id}`,{method:"PATCH",body:JSON.stringify({verification_status:decision,review_note:note.trim()})});
      await refresh();
    }catch(e){setError(errorMessage(e));}
  }
  return <>
    <PageHeading eyebrow="WORKFORCE TIMEKEEPING" title="Attendance & payroll export" description="Review shift clock-in/out events, manager verification and late-arrival minutes." action={<button className="btn primary" onClick={exportCsv}><ArrowDownToLine size={15}/> Export CSV</button>}/>
    <ErrorBox error={error}/>
    <section className="panel"><div className="filter-bar"><label>From<input type="date" value={start} onChange={e=>setStart(e.target.value)}/></label><label>To<input type="date" value={end} onChange={e=>setEnd(e.target.value)}/></label><button className="btn secondary" onClick={refresh}><RefreshCw size={15}/> Apply filters</button></div>
    {loading?<Loading/>:rows.length?<div className="table-wrap"><table><thead><tr><th>Employee</th><th>Work date</th><th>Event</th><th>Similarity</th><th>Liveness</th><th>Verification</th><th>Late</th></tr></thead><tbody>{rows.map(row=><tr key={row.id}><td><strong>{row.full_name}</strong><small>{row.employee_code}</small></td><td>{row.local_work_date}</td><td><span className={`attendance-pill ${row.attendance_type}`}>{row.attendance_type.replace("_"," ")}</span><small>{new Date(row.observed_at).toLocaleTimeString()}</small></td><td>{Number(row.similarity).toFixed(3)}</td><td>{row.liveness_score==null?"Not scored":Number(row.liveness_score).toFixed(3)}</td><td><Status value={row.verification_status}/>{row.review_note&&<small>{row.review_note}</small>}{row.verification_status==="needs_review"&&<div className="attendance-review-actions"><button className="text-button" onClick={()=>reviewAttendance(row,"manual_override")}>Manual approve</button><button className="text-button danger-text" onClick={()=>reviewAttendance(row,"rejected")}>Reject</button></div>}</td><td>{row.late_minutes} min</td></tr>)}</tbody></table></div>:<Empty icon={Clock3} title="No attendance records for this period" text="Verified and manager-review attendance events will appear here."/>}
    </section>
  </>;
}

function IncidentsPage() {
  const [incidents,setIncidents]=useState([]);const [status,setStatus]=useState("open");const [loading,setLoading]=useState(true);const [error,setError]=useState("");const [evidenceUrl,setEvidenceUrl]=useState("");const [evidenceType,setEvidenceType]=useState("snapshot");const [deliveryOpen,setDeliveryOpen]=useState("");const [deliveryRows,setDeliveryRows]=useState({});
  async function refresh(){setLoading(true);setError("");try{setIncidents(await api(`/api/v1/incidents?status=${status}&limit=200`));}catch(e){setError(errorMessage(e));}finally{setLoading(false);}}
  useEffect(()=>{refresh();},[status]);
  async function update(id,newStatus){const note=window.prompt("Review note (optional):","");try{await api(`/api/v1/incidents/${id}`,{method:"PATCH",body:JSON.stringify({status:newStatus,review_note:note||null})});refresh();}catch(e){setError(errorMessage(e));}}
  async function viewEvidence(id,kind="snapshot"){
    try{
      const blob=await apiBlob(incidentEvidencePath(id,kind));
      setEvidenceType(kind);
      setEvidenceUrl(URL.createObjectURL(blob));
    }catch(e){setError(kind==="clip"?"No video clip is attached to this incident.":errorMessage(e));}
  }
  async function toggleDeliveries(id){
    if(deliveryOpen===id){setDeliveryOpen("");return;}
    setDeliveryOpen(id);
    if(deliveryRows[id])return;
    try{
      const rows=await api(`/api/v1/incidents/${id}/deliveries`);
      setDeliveryRows(current=>({...current,[id]:rows}));
    }catch(e){setError(errorMessage(e));}
  }
  async function exportReport(item){
    try{
      const deliveries=await api(`/api/v1/incidents/${item.id}/deliveries`);
      let evidenceDataUrl=null;
      try{
        const evidenceBlob=await apiBlob(`/api/v1/incidents/${item.id}/evidence`);
        evidenceDataUrl=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result);
          reader.onerror=()=>reject(new Error("Could not read incident snapshot"));
          reader.readAsDataURL(evidenceBlob);
        });
      }catch{
        // A report remains useful when the edge node did not attach a snapshot.
      }
      const html=buildIncidentReportHtml(item,deliveries,new Date(),evidenceDataUrl);
      const blob=new Blob([html],{type:"text/html;charset=utf-8"});
      const url=URL.createObjectURL(blob);
      const link=document.createElement("a");
      link.href=url;
      link.download=`melyqra-guard-incident-${item.id}.html`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){setError(errorMessage(e));}
  }
  return <>
    <PageHeading eyebrow="SECURITY OPERATIONS" title="Incident review" description="Review zone breaches, tripwire events and snapshots reported by connected edge nodes." action={<button className="btn secondary" onClick={refresh}><RefreshCw size={15}/> Refresh</button>}/>
    <ErrorBox error={error}/>
    <section className="panel"><div className="filter-bar"><label>Incident status<select value={status} onChange={e=>setStatus(e.target.value)}><option value="open">Open</option><option value="acknowledged">Acknowledged</option><option value="resolved">Resolved</option><option value="false_positive">False positive</option></select></label></div>
    {loading?<Loading/>:incidents.length?<div className="incident-list">{incidents.map(item=><article className="incident-card" key={item.id}>
      <div className="incident-icon"><AlertTriangle size={19}/></div><div className="incident-main"><div className="incident-title"><strong>{item.event_type.replaceAll("_"," ")}</strong><Severity value={item.severity}/><Status value={item.status}/></div><p>{item.description}</p><div className="incident-meta"><span><Clock3 size={13}/>{new Date(item.detected_at).toLocaleString()}</span><span>Confidence {(item.confidence*100).toFixed(0)}%</span><span>Camera {item.camera_id.slice(0,8)}</span></div>
        <div className="incident-actions"><button type="button" onClick={()=>viewEvidence(item.id,"snapshot")} className="text-button">View snapshot <ChevronRight size={13}/></button><button type="button" onClick={()=>viewEvidence(item.id,"clip")} className="text-button">View video clip <Video size={13}/></button><button type="button" onClick={()=>exportReport(item)} className="text-button">Export report <Download size={13}/></button><button type="button" onClick={()=>toggleDeliveries(item.id)} className="text-button">Delivery log</button>{item.status==="open"&&<><button className="text-button" onClick={()=>update(item.id,"acknowledged")}>Acknowledge</button><button className="text-button" onClick={()=>update(item.id,"resolved")}>Resolve</button><button className="text-button danger-text" onClick={()=>update(item.id,"false_positive")}>False positive</button></>}</div>
        {deliveryOpen===item.id&&<div className="delivery-log">{(deliveryRows[item.id]||[]).length?(deliveryRows[item.id]||[]).map((delivery,index)=><div className="delivery-log-item" key={delivery.channel+index}><div><strong>{delivery.channel.replace("_"," ")}</strong><small>{delivery.attempts} attempt(s) · {delivery.delivered_at?new Date(delivery.delivered_at).toLocaleString():"not delivered"}</small>{delivery.last_error&&<small className="delivery-error">{delivery.last_error}</small>}</div><Status value={delivery.status}/></div>):<small>No delivery records yet. The escalation worker may still be processing this incident, or no channel is enabled for its contacts.</small>}</div>}
      </div></article>)}</div>:<Empty icon={ShieldCheck} title="No incidents in this view" text="New security events will be listed for operator review."/>}
    </section>
    {evidenceUrl&&<Modal title={evidenceType==="clip"?"Incident video evidence":"Incident snapshot"} onClose={()=>{URL.revokeObjectURL(evidenceUrl);setEvidenceUrl("");}}>{evidenceType==="clip"?<video className="evidence-image" src={evidenceUrl} controls autoPlay/>:<img src={evidenceUrl} alt="Incident snapshot" className="evidence-image"/>}</Modal>}
  </>;
}

function SitesPage() {
  const [sites,setSites]=useState([]);const [shifts,setShifts]=useState([]);const [selected,setSelected]=useState("");const [error,setError]=useState("");const [busy,setBusy]=useState(false);
  const [siteForm,setSiteForm]=useState({name:"",timezone:"Africa/Nairobi"});
  const [shiftForm,setShiftForm]=useState({name:"Day shift",start_time:"08:00:00",end_time:"17:00:00",clock_in_start:"06:00:00",clock_in_end:"11:00:00",clock_out_start:"15:00:00",grace_minutes:10,minimum_gap_minutes:240});
  async function refresh(){const locations=await api("/api/v1/sites");setSites(locations);if(!selected&&locations[0])setSelected(locations[0].id);if(selected){setShifts(await api(`/api/v1/shifts?site_id=${selected}`));} }
  useEffect(()=>{refresh().catch(e=>setError(errorMessage(e)));},[]);
  useEffect(()=>{if(selected)api(`/api/v1/shifts?site_id=${selected}`).then(setShifts).catch(e=>setError(errorMessage(e)));},[selected]);
  async function addSite(e){e.preventDefault();setBusy(true);try{const site=await api("/api/v1/sites",{method:"POST",body:JSON.stringify(siteForm)});setSiteForm({name:"",timezone:"Africa/Nairobi"});await refresh();setSelected(site.id);}catch(e){setError(errorMessage(e));}finally{setBusy(false);}}
  async function addShift(e){e.preventDefault();if(!selected)return;setBusy(true);try{await api("/api/v1/shifts",{method:"POST",body:JSON.stringify({...shiftForm,site_id:selected,grace_minutes:Number(shiftForm.grace_minutes),minimum_gap_minutes:Number(shiftForm.minimum_gap_minutes)})});await refresh();}catch(e){setError(errorMessage(e));}finally{setBusy(false);}}

  const currentSite=sites.find(site=>site.id===selected);
  async function toggleClosed(){
    if(!currentSite)return;
    setBusy(true);setError("");
    try{
      await api(`/api/v1/sites/${selected}`,{method:"PATCH",body:JSON.stringify({is_closed:!currentSite.is_closed})});
      await refresh();
    }catch(e){setError(errorMessage(e));}finally{setBusy(false);}
  }
  return <>
    <PageHeading eyebrow="LOCATION CONFIGURATION" title="Sites & shifts" description="Manage multi-site premises, local timezones and staff attendance schedules."/>
    <ErrorBox error={error}/>
    <div className="content-grid">
      <section className="panel"><div className="panel-head"><div><h2>Premises</h2><p>Tenant locations and timezone settings</p></div></div>
        
        {currentSite&&<div className="site-armed-control"><div><b>{currentSite.is_closed?"Premises marked closed":"Premises open"}</b><small>{currentSite.is_closed?"Closed state arms all armed-only zones.":"Quiet hours arm zones automatically; mark closed to arm immediately."}</small></div><button className="btn primary" onClick={toggleClosed} disabled={busy}>{currentSite.is_closed?"Reopen site":"Mark site closed"}</button></div>}
<div className="site-select-list">{sites.map(s=><button className={`site-select ${selected===s.id?"selected":""}`} key={s.id} onClick={()=>setSelected(s.id)}><MapPin size={17}/><span><b>{s.name}</b><small>{s.timezone}</small></span><Status value={s.is_closed?"closed":"open"}/></button>)}</div>
        <form className="stack-form divider-top" onSubmit={addSite}><h3>Add a site</h3><label>Site name<input value={siteForm.name} onChange={e=>setSiteForm({...siteForm,name:e.target.value})} required/></label><label>Timezone<input value={siteForm.timezone} onChange={e=>setSiteForm({...siteForm,timezone:e.target.value})} required/></label><button className="btn secondary" disabled={busy}><Plus size={14}/> Add location</button></form>
      </section>
      <section className="panel"><div className="panel-head"><div><h2>Shift schedules</h2><p>Clock-in/out windows and debounce rules</p></div></div>
        <div className="shift-list">{shifts.map(s=><div className="shift-card" key={s.id}><div><b>{s.name}</b><small>{s.start_time.slice(0,5)} â€“ {s.end_time.slice(0,5)}</small></div><span>{s.grace_minutes} min grace</span><span>{s.minimum_gap_minutes} min min-gap</span></div>)}</div>
        <form className="stack-form divider-top" onSubmit={addShift}><h3>Create shift</h3><label>Shift name<input value={shiftForm.name} onChange={e=>setShiftForm({...shiftForm,name:e.target.value})}/></label>
          <div className="form-row"><label>Start time<input type="time" value={shiftForm.start_time.slice(0,5)} onChange={e=>setShiftForm({...shiftForm,start_time:e.target.value+":00"})}/></label><label>End time<input type="time" value={shiftForm.end_time.slice(0,5)} onChange={e=>setShiftForm({...shiftForm,end_time:e.target.value+":00"})}/></label></div>
          <div className="form-row"><label>Clock-in starts<input type="time" value={shiftForm.clock_in_start.slice(0,5)} onChange={e=>setShiftForm({...shiftForm,clock_in_start:e.target.value+":00"})}/></label><label>Clock-in ends<input type="time" value={shiftForm.clock_in_end.slice(0,5)} onChange={e=>setShiftForm({...shiftForm,clock_in_end:e.target.value+":00"})}/></label></div>
          <div className="form-row"><label>Clock-out starts<input type="time" value={shiftForm.clock_out_start.slice(0,5)} onChange={e=>setShiftForm({...shiftForm,clock_out_start:e.target.value+":00"})}/></label><label>Grace (minutes)<input type="number" min="0" max="240" value={shiftForm.grace_minutes} onChange={e=>setShiftForm({...shiftForm,grace_minutes:e.target.value})}/></label></div>
          <label>Minimum gap before clock-out (minutes)<input type="number" min="0" max="1440" value={shiftForm.minimum_gap_minutes} onChange={e=>setShiftForm({...shiftForm,minimum_gap_minutes:e.target.value})}/></label>
          <button className="btn primary" disabled={busy||!selected}><Plus size={14}/> Save shift</button>
        </form>
      </section>
    </div>
  </>;
}

function Modal({title,onClose,children}) {
  return <div className="modal-backdrop" onClick={onClose}><div className="modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><h2>{title}</h2><button className="icon-button" onClick={onClose}><X size={18}/></button></div>{children}</div></div>;
}

function ConsoleApp({ onSignOut }) {
  const [authenticated,setAuthenticated]=useState(true);
  const [page,setPage]=useState(() => new URLSearchParams(window.location.search).get("page") || "overview");
  function logout(){clearApiKey();localStorage.removeItem("melyqraGuard.deviceAlerts");setAuthenticated(false);onSignOut();}
  if(!authenticated)return null;
  let content;
  switch(page){
    case "cameras": content=<CameraPage/>;break;
    case "incidents": content=<IncidentsPage/>;break;
    case "staff": content=<StaffPage/>;break;
    case "attendance": content=<AttendancePage/>;break;
    case "sites": content=<SitesPage/>;break;
    case "escalation": content=<MobileAlertsPage/>;break;
    default: content=<Overview goTo={setPage}/>;
  }
  return <Shell page={page} setPage={setPage} onLogout={logout}>{content}</Shell>;
}

function GoogleSignIn({ error, onStart, busy }) {
  return <div className="login-shell"><div className="login-holo" aria-hidden="true"><HoloMosaic color="#120f17" metalColor="#e8ebf1" spectrum="full" tileSize={1} gap={0.08} scatter={0.3} tilt={0.35} saturation={0.1} intensity={1.25} ripple={0.6} glitter={0.85} sheen={0.8} grain={0.08} speed={0.5} intro={true} mouseInteraction={true} flipOnClick={true} className="login-holo-canvas"/></div><div className="login-card">
    <img className="brand-mark" src="/icons/melyqra-guard.svg" alt="Melyqra Guard"/>
    <p className="eyebrow">MELYQRA TECH · SECURITY OPERATIONS</p>
    <h1>Melyqra Guard</h1>
    <p className="muted">Create your account or sign in securely with Google. You will set up your organisation after signing in.</p>
    {Object.keys(fieldErrors).length>0 && <div className="alert error" role="alert">Please correct the highlighted fields: {Object.keys(fieldErrors).map(name=>name.replaceAll("_"," ")).join(", ")}.</div>}
      {error && <div className="alert error" role="alert"><strong>Submission failed:</strong> {error}</div>}
    <button className="btn primary full" disabled={busy} onClick={onStart}>
      {busy ? <LoaderCircle className="spin" size={16}/> : <ShieldCheck size={16}/>} Continue with Google
    </button>
    <p className="fine-print">Your Google account identifies you. Organisation access is granted separately through owner membership or an invitation.</p>
    <div className="login-links"><a className="login-legal-link" href="/" >Back to Melyqra Guard website</a><a className="login-legal-link" href="/legal-notice" target="_blank" rel="noreferrer">Legal notice · Kenya</a></div>
  </div></div>;
}

function AccountSetup({ user, onComplete, onSignOut }) {
  const [form,setForm]=useState({
    business_name:"",business_type:"Commercial premises",country:"Kenya",
    contact_name:user?.user_metadata?.full_name || user?.user_metadata?.name || "",
    contact_email:user?.email || "",contact_phone:"",site_name:"Main premises",site_address:"",operational_details:"",timezone:"Africa/Nairobi"
  });
  const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [fieldErrors,setFieldErrors]=useState({});
  function update(event){
    const {name,value}=event.target;
    setForm(current=>({...current,[name]:value}));
    setFieldErrors(current=>{const next={...current};delete next[name];return next;});
    setError("");
  }
  async function submit(event){
    event.preventDefault();setError("");
    const invalid=validateAccountSetup(form);
    setFieldErrors(invalid);
    if(Object.keys(invalid).length){
      const firstInvalid=event.currentTarget.querySelector("[aria-invalid='true']");
      firstInvalid?.focus();
      return;
    }
    setBusy(true);
    try{await setupInitialAccount(form);await onComplete();}
    catch(err){setError(describeSetupError(err));}
    finally{setBusy(false);}
  }
  function fieldError(name){return fieldErrors[name]?<span id={`setup-${name}-error`} className="field-error" role="alert">{fieldErrors[name]}</span>:null;}
  function fieldProps(name){return {"aria-invalid":Boolean(fieldErrors[name]),"aria-describedby":fieldErrors[name]?`setup-${name}-error`:undefined};}
  return <div className="login-shell"><div className="login-holo" aria-hidden="true"><HoloMosaic color="#120f17" metalColor="#e8ebf1" spectrum="full" tileSize={1} gap={0.08} scatter={0.3} tilt={0.35} saturation={0.1} intensity={1.25} ripple={0.6} glitter={0.85} sheen={0.8} grain={0.08} speed={0.5} intro={true} mouseInteraction={true} flipOnClick={true} className="login-holo-canvas"/></div><div className="login-card onboarding-card">
    <p className="eyebrow">ACCOUNT SETUP / 01</p><h1>Set up your organisation</h1>
    <p className="muted">Your Google account is ready. Add your organisation and first premises to open your Guard dashboard.</p>
    <form onSubmit={submit} className="stack-form" noValidate>
      <label>Organisation / business name<input name="business_name" value={form.business_name} onChange={update} {...fieldProps("business_name")} maxLength={120} placeholder="e.g. Melyqra Tech"/>{fieldError("business_name")}</label>
      <label>Business type<select name="business_type" value={form.business_type} onChange={update} {...fieldProps("business_type")}><option>Commercial premises</option><option>Residential estate</option><option>Property management</option><option>Industrial facility</option><option>Retail</option><option>Hospitality</option><option>Other</option></select>{fieldError("business_type")}</label>
      <label>Country<input name="country" value={form.country} onChange={update} {...fieldProps("country")}/>{fieldError("country")}</label>
      <label>Contact person<input name="contact_name" value={form.contact_name} onChange={update} {...fieldProps("contact_name")}/>{fieldError("contact_name")}</label>
      <label>Contact email<input type="email" name="contact_email" value={form.contact_email} onChange={update} {...fieldProps("contact_email")}/>{fieldError("contact_email")}</label>
      <label>Contact phone<input type="tel" name="contact_phone" value={form.contact_phone} onChange={update} {...fieldProps("contact_phone")} placeholder="+254712345678"/>{fieldError("contact_phone")}</label>
      <label>First premises name<input name="site_name" value={form.site_name} onChange={update} {...fieldProps("site_name")}/>{fieldError("site_name")}</label>
      <label>Premises address<input name="site_address" value={form.site_address} onChange={update} {...fieldProps("site_address")} maxLength={250} placeholder="Street / estate, town or city, county, Kenya"/>{fieldError("site_address")}</label>
      <label>Operational details<textarea name="operational_details" value={form.operational_details} onChange={update} {...fieldProps("operational_details")} rows={3} maxLength={2000} placeholder="Operating hours, entrances, site notes (optional)"/>{fieldError("operational_details")}</label>
      <label>Timezone<input name="timezone" value={form.timezone} onChange={update} {...fieldProps("timezone")}/>{fieldError("timezone")}</label>
      {error && <div className="alert error">{error}</div>}
      <button className="btn primary full" disabled={busy}>{busy?<LoaderCircle className="spin" size={16}/>:<ShieldCheck size={16}/>} Create organisation & continue</button>
    </form>
    <div className="login-links"><a className="login-legal-link" href="/">Back to Melyqra Guard website</a><button className="reset" onClick={onSignOut}>Sign out</button></div>
  </div></div>;
}

export default function App() {
  const [user,setUser]=useState(null);const [memberships,setMemberships]=useState([]);
  const [loading,setLoading]=useState(true);const [busy,setBusy]=useState(false);const [error,setError]=useState("");
  async function reloadAccount(){
    const current=await getCurrentUser();setUser(current);
    if(current){const rows=await getMemberships();setMemberships(rows);}
    else setMemberships([]);
  }
  useEffect(()=>{let active=true;(async()=>{
    try{await finishGoogleRedirect();const current=await getCurrentUser();if(!active)return;setUser(current);if(current)setMemberships(await getMemberships());}
    catch(err){if(active)setError(errorMessage(err));}
    finally{if(active)setLoading(false);}
  })();return()=>{active=false;};},[]);
  async function signIn(){setBusy(true);setError("");try{await startGoogleSignIn();}catch(err){setError(errorMessage(err));setBusy(false);}}
  async function signOut(){await signOutGoogle();setUser(null);setMemberships([]);}
  if(loading)return <div className="login-shell"><div className="login-card"><LoaderCircle className="spin"/><p className="muted">Checking your secure session…</p></div></div>;
  if(!user)return <GoogleSignIn error={error} onStart={signIn} busy={busy}/>;
  if(!memberships.length)return <AccountSetup user={user} onComplete={reloadAccount} onSignOut={signOut}/>;
  return <ConsoleApp onSignOut={signOut}/>;
}


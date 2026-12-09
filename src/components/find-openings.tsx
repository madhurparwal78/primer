"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { httpHref } from "@/lib/safe-url";

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-");
const enc = encodeURIComponent;

/** Each board's own public search URL for a role and optional location. */
export function portalGroups(role: string, location: string) {
  const r = role.trim(), l = location.trim(), rs = slug(r), ls = slug(l);
  return [
    { name: "Global", links: [
      { name: "LinkedIn Jobs", url: `https://www.linkedin.com/jobs/search/?keywords=${enc(r)}${l ? `&location=${enc(l)}` : ""}` },
      { name: "Indeed", url: `https://www.indeed.com/jobs?q=${enc(r)}${l ? `&l=${enc(l)}` : ""}` },
      { name: "Glassdoor", url: `https://www.glassdoor.com/Job/jobs.htm?sc.keyword=${enc(r)}${l ? `&locKeyword=${enc(l)}` : ""}` },
    ] },
    { name: "Startups", links: [
      { name: "Wellfound", url: l ? `https://wellfound.com/role/l/${rs}/${ls}` : `https://wellfound.com/role/${rs}` },
      { name: "Y Combinator Work at a Startup", url: `https://www.workatastartup.com/jobs?query=${enc(r)}` },
    ] },
    { name: "Remote", links: [
      { name: "We Work Remotely", url: `https://weworkremotely.com/remote-jobs/search?term=${enc(r)}` },
      { name: "Remote OK", url: `https://remoteok.com/?search=${enc(r)}` },
    ] },
    { name: "India", links: [
      { name: "Naukri", url: `https://www.naukri.com/${rs}-jobs${l ? `-in-${ls}` : ""}?k=${enc(r)}${l ? `&l=${enc(l)}` : ""}` },
      { name: "Instahyre", url: `https://www.instahyre.com/${rs}-jobs${l ? `-in-${ls}` : ""}/` },
      { name: "Cutshort", url: `https://cutshort.io/jobs/${rs}-jobs${l ? `-in-${ls}` : ""}` },
      { name: "foundit", url: `https://www.foundit.in/srp/results?query=${enc(r)}${l ? `&locations=${enc(l)}` : ""}` },
    ] },
  ];
}

/** Collapsed links to other job sites' own searches, shown under Matches. */
export function FindOpenings({ initialRole, initialLocation = "" }: { initialRole: string; initialLocation?: string }) {
  const [role, setRole] = useState(initialRole);
  const [location, setLocation] = useState(initialLocation);
  const ready = slug(role).length > 0;
  return (
    <details className="run-details find-openings" data-testid="find-openings">
      <summary>Also search on other sites</summary>
      <div className="grid-2">
        <label className="field"><span>Role</span>
          <input value={role} maxLength={120} placeholder="Frontend engineer" onChange={(e) => setRole(e.target.value)} data-testid="openings-role" />
        </label>
        <label className="field"><span>Location <span className="muted">(optional)</span></span>
          <input value={location} maxLength={80} placeholder="Bengaluru" onChange={(e) => setLocation(e.target.value)} data-testid="openings-location" />
        </label>
      </div>
      {ready ? (
        <div className="portal-groups">
          {portalGroups(role, location).map((g) => (
            <section key={g.name} aria-label={g.name}>
              <h3>{g.name}</h3>
              <ul>
                {g.links.map((x) => (
                  <li key={x.name}>
                    <a href={httpHref(x.url)} target="_blank" rel="noopener noreferrer" data-testid="portal-link">
                      {x.name} <ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : <p className="muted">Type a role to get search links.</p>}
      <p className="meta">Opens each site&apos;s own search in a new tab.</p>
    </details>
  );
}

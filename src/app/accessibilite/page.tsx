import type { Metadata } from "next";
import { ACCESSIBILITY_STATUS_LABELS } from "@mairie360/lib-components/shell";
import LegalPage from "../../components/LegalPage";
import { orToComplete, readLegalConfig } from "../../lib/legal-config";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Déclaration d’accessibilité | Mairie360" };

// Accessibility statement of the instance (art. 47 of law 2005-102, RGAA), public like the other
// legal pages. Status, rate, date, contact and the contents not yet accessible come from the
// "accessibility" block of LEGAL_CONFIG (Devops/Deploiment global.legal); the statement is carried
// by Mairie 360 for the mairie's space.
export default function AccessibilityStatementPage() {
  const legal = readLegalConfig();
  const { status, rate, date, contact, nonCompliant } = legal.accessibility;
  const label = ACCESSIBILITY_STATUS_LABELS[status];
  const space = legal.mairie.name ? `l’espace agents et élus de la ${legal.mairie.name}` : "l’espace agents et élus de la mairie";
  return (
    <LegalPage title="Déclaration d’accessibilité">
      <section>
        <p>
          Mairie 360 s’engage à rendre ses services numériques accessibles, conformément à l’article 47 de la loi
          n° 2005-102 du 11 février 2005. Cette déclaration s’applique à {space} (connexion et modules).
        </p>
      </section>
      <section>
        <h2>État de conformité</h2>
        <p>
          Ce service est <strong>{label}</strong> avec le référentiel général d’amélioration de l’accessibilité
          (RGAA), version 4.1.2.
        </p>
      </section>
      <section>
        <h2>Résultats des tests</h2>
        <p>
          {rate === null
            ? `Taux de conformité : ${orToComplete("")}.`
            : `${rate.toLocaleString("fr-FR")} % des critères du RGAA applicables sont respectés.`}
        </p>
      </section>
      {status !== "full" && (
        <section>
          <h2>Contenus non accessibles</h2>
          {nonCompliant.length > 0 ? (
            <ul>
              {nonCompliant.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : (
            <p>{orToComplete("")}</p>
          )}
        </section>
      )}
      <section>
        <h2>Établissement de cette déclaration</h2>
        <p>
          Déclaration établie le {orToComplete(date)}, à partir de l’audit automatisé réalisé à chaque mise en
          production (outil axe-core, navigateur Chromium).
        </p>
      </section>
      <section>
        <h2>Retour d’information et contact</h2>
        <p>
          Si vous n’arrivez pas à accéder à un contenu ou à un service, écrivez à{" "}
          {contact ? (
            <a href={`mailto:${contact}`} className="text-[var(--mairie-accent)] underline underline-offset-2">{contact}</a>
          ) : (
            orToComplete("")
          )}{" "}
          pour obtenir une alternative accessible.
        </p>
      </section>
      <section>
        <h2>Voies de recours</h2>
        <p>
          Si vous n’avez pas obtenu de réponse satisfaisante, vous pouvez saisir le Défenseur des droits : formulaire
          en ligne, chat, délégué de votre région, ou courrier gratuit à Défenseur des droits, Libre réponse 71120,
          75342 Paris CEDEX 07.
        </p>
      </section>
    </LegalPage>
  );
}

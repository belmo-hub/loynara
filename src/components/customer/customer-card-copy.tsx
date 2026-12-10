import { happyHourEnd } from "@/lib/happy-hour";
import { unitWord } from "@/lib/units";

/** A programme's last day (YYYY-MM-DD) as the card and the join page write it: „21. Dezember 2026“. */
export const programmeEndDate = (day: string, locale: "de" | "fr" = "de") =>
  new Intl.DateTimeFormat(locale === "fr" ? "fr-FR" : "de-DE", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

// Guest card copy in German (Du-form) and French. Texts that e2e specs read are kept word for word.
const de = {
  yourCard: "Deine Treuekarte", cardLabel: "Deine Treuekarte", footer: "Mit Loynara",
  unit: (n: number, kind: "stamps" | "points") => unitWord(n, kind, "de"),
  still: "Noch",
  // The card's progress line says what the Wallet reminder says (Marketing, 23 Oct): the reward after a colon, no quotes.
  toReward: (unit: string) => `${unit} bis zu deiner Prämie:`,
  readyFor: "Deine Prämie ist bereit:",
  readyOne: "Deine Prämie ist bereit.", readyMany: (n: number) => `${n} Prämien sind bereit.`, readyTag: "Prämie bereit",
  nextGoal: (n: string, unit: string, title: string) => `Nächstes Ziel: noch ${n} ${unit} für „${title}“.`,
  balance: "Gesammelt",
  rewardReady: "Prämie verfügbar. Lass sie an der Kasse einlösen.",
  remaining: (n: string, unit: string, title: string) => `Noch ${n} ${unit} für „${title}“.`,
  refresh: "Karte aktualisieren", refreshing: "Wird aktualisiert …",
  refreshFailed: "Die Karte konnte nicht aktualisiert werden. Du siehst den zuletzt geladenen Stand. Versuch es gleich noch einmal.",
  codeHeading: "Dein QR-Code", qrAlt: "QR-Code für Karte", missingQr: "QR-Code nicht verfügbar. Nenne an der Kasse deine Kartennummer.",
  cardNumber: "Kartennummer", cardNumberHint: "An der Kasse nennen, falls der Code nicht scannt.",
  showToRedeem: "Zum Einlösen an der Kasse zeigen.",
  walletTitle: "In Wallet speichern",
  walletIntro: "Deine Karte liegt dann bei deinen anderen Karten auf dem Handy. Stempel und Prämien aktualisieren sich dort automatisch; bestätigt wird weiterhin an der Kasse.",
  // ENG-148, cards 23–26: copy-rest R20, Marketing FINAL 28 Oct. The ready band says rewardReady in two lines.
  goodToKnow: "Gut zu wissen", yourCardHead: "Deine Karte", walletRow: "Stand aktualisiert sich automatisch",
  readyTitle: "Prämie verfügbar.", readyText: "Lass sie an der Kasse einlösen.",
  of: (n: string, total: string) => `${n} von ${total}`, showAll: "Alle anzeigen",
  addApple: "Hinzufügen zu Apple Wallet", addGoogle: "Hinzufügen zu Google Wallet", walletLoading: "Wird vorbereitet …",
  googleDemo: "Google Wallet ist für dieses Geschäft noch in der Testphase. Speichern ist nur mit freigegebenen Testkonten möglich.",
  chooseReward: "Deine Prämien", rewardsGroup: "Prämien", redeemable: "Einlösbar", short: (n: string) => `noch ${n}`,
  save: "So findest du deine Karte wieder",
  stepBookmark: "Speichere diese Seite als Lesezeichen oder auf dem Home-Bildschirm.",
  stepScanAgain: "Oder scanne am Tresen wieder den QR-Code: In diesem Browser findest du dann deine Karte wieder. Im privaten Modus oder nach dem Löschen der Browserdaten klappt das nicht.",
  stepNumber: (locator: string) => <>Notiere dir deine Kartennummer <strong>{locator}</strong>. Damit findet das Geschäft deine Karte und kann dir nach einer Prüfung einen neuen Kartenlink geben.</>,
  linkWarning: "Wer den Kartenlink hat, kann die Karte öffnen. Gib ihn nicht weiter.",
  copyLink: "Kartenlink kopieren", copied: "Kartenlink kopiert.", copyFailed: "Kopieren nicht möglich. Speichere diese Seite über deinen Browser.",
  activity: "Letzte Aktivität", activityEmpty: "Noch nichts gesammelt. Hier erscheint alles, was die Kasse auf deiner Karte bestätigt.",
  endsOn: (date: string) => `Diese Karte endet am ${date}.`,
  endsWindow: (points: boolean) => `Bis dahin kannst du weiter ${points ? "Punkte" : "Stempel"} sammeln und Prämien einlösen.`,
  // Level and challenge (the level names and the challenge sentence come from the server).
  levelTitle: (name: string) => `Dein Level: ${name}`, noLevel: "Noch kein Level",
  levelUntil: (name: string, until: string) => `${name} bis ${until}`, levelUntilRest: ", auch ohne weiteren Besuch.",
  perk: (perk: string) => `Dein Vorteil: ${perk}`,
  levelNext: (n: number, name: string) => `Noch ${n} ${n === 1 ? "Besuch" : "Besuche"} in 90 Tagen bis ${name}.`, levelTop: "Höchstes Level erreicht.",
  levelRule: "Das Level zählt deine Besuche der letzten 90 Tage. Ohne Besuch sinkt es wieder; das Datum beim Level sagt, bis wann es sicher gilt.",
  challenge: "Monats-Challenge", challengeDone: "Geschafft! Der Bonus ist gutgeschrieben.", challengeDoneShort: "geschafft",
  challengeProgress: (visits: number, target: number) => `${visits} von ${target} Besuchen`,
  expiryList: "Deine Punkte verfallen:",
  // ENG-089 (Marketing v1.8 §9, Legal 24 Oct): a card inside its win-back window; [Datum] is the window's last day. The
  // „Bedingungen“ link to the rules is Legal's condition for leaving the exclusions out of this line.
  winback: (points: boolean, bonus: number, day: string) => `Willkommen zurück! Bis zum ${day} gibt's bei deinem nächsten Besuch ${points ? `${bonus} ${bonus === 1 ? "Punkt" : "Punkte"}` : "1 Stempel"} extra.`,
  conditions: "Bedingungen",
  happyHour: (until: string) => `Doppelte Punkte bis ${happyHourEnd(until)}`, rules: "Programmregeln", news: "Neuigkeiten", review: "Auf Google bewerten", terms: "Weitere Teilnahmebedingungen", privacy: "Datenschutz", export: "Meine Kartendaten exportieren",
  closeCard: "Karte schließen", confirmClose: "Schließung verbindlich bestätigen", closing: "Wird geschlossen …",
  closeMessage: (wallet: boolean): string => wallet
    ? "Exportiere deine Kartendaten zuerst. Danach funktionieren dieser Kartenlink, der QR-Code und eine in Wallet gespeicherte Karte nicht mehr; das Guthaben ist nicht mehr nutzbar. Kontakt- und Wiederherstellungsdaten werden entfernt. Buchungen und Einlösungen bleiben vorerst unter einer pseudonymen Karten-ID gespeichert, bis eine geprüfte Aufbewahrungsregel feststeht."
    : "Exportiere deine Kartendaten zuerst. Danach funktionieren dieser Kartenlink und der QR-Code nicht mehr; das Guthaben ist nicht mehr nutzbar. Kontakt- und Wiederherstellungsdaten werden entfernt. Buchungen und Einlösungen bleiben vorerst unter einer pseudonymen Karten-ID gespeichert, bis eine geprüfte Aufbewahrungsregel feststeht.",
};

export type Copy = typeof de;

const fr: Copy = {
  yourCard: "Votre carte de fidélité", cardLabel: "Votre carte de fidélité", footer: "Avec Loynara",
  unit: (n, kind) => unitWord(n, kind, "fr"),
  still: "Encore",
  toReward: (unit) => `${unit} avant votre récompense :`,
  readyFor: "Votre récompense est prête :",
  readyOne: "Votre récompense est prête.", readyMany: (n) => `${n} récompenses sont prêtes.`, readyTag: "Récompense prête",
  nextGoal: (n, unit, title) => `Prochain objectif : encore ${n} ${unit} pour « ${title} ».`,
  balance: "Votre solde",
  rewardReady: "Récompense disponible. Demandez son utilisation en caisse.",
  remaining: (n, unit, title) => `Encore ${n} ${unit} pour « ${title} ».`,
  refresh: "Actualiser le solde", refreshing: "Actualisation …",
  refreshFailed: "Le solde n’a pas pu être actualisé. Le dernier solde chargé est affiché. Veuillez réessayer.",
  codeHeading: "Votre QR code", qrAlt: "QR code de la carte", missingQr: "QR code indisponible. Indiquez votre numéro de carte en caisse.",
  cardNumber: "Numéro de carte", cardNumberHint: "À indiquer en caisse si le code ne se scanne pas.",
  showToRedeem: "À présenter en caisse pour utiliser la récompense.",
  walletTitle: "Ajouter à Wallet",
  walletIntro: "Votre carte rejoint vos autres cartes sur le téléphone. Tampons et récompenses s’y mettent à jour automatiquement ; les opérations restent confirmées en caisse.",
  // No new French copy for now (founder, 28 Oct): these stay German until French is commissioned.
  goodToKnow: de.goodToKnow, yourCardHead: de.yourCardHead, walletRow: de.walletRow, readyTitle: "Récompense disponible.", readyText: "Demandez son utilisation en caisse.",
  of: (n, total) => `${n} sur ${total}`, showAll: de.showAll,
  addApple: "Ajouter à Apple Wallet", addGoogle: "Ajouter à Google Wallet", walletLoading: "Préparation …",
  googleDemo: "Google Wallet est encore en phase de test pour ce commerce. L’enregistrement n’est possible que pour des comptes de test autorisés.",
  chooseReward: "Vos récompenses", rewardsGroup: "Récompenses", redeemable: "Disponible", short: (n) => `encore ${n}`,
  save: "Comment retrouver votre carte",
  stepBookmark: "Ajoutez cette page aux favoris ou à l’écran d’accueil.",
  stepScanAgain: "Ou scannez simplement le QR code au comptoir lors de votre prochaine visite : sur ce téléphone et dans ce navigateur, nous vous proposerons alors votre carte. Cela ne fonctionne pas en navigation privée ni après la suppression des données du navigateur.",
  stepNumber: (locator) => <>Notez votre numéro de carte <strong>{locator}</strong>. Si vous perdez l’accès à cette carte, le commerce peut la retrouver avec ce numéro et, après vérification, vous remettre un nouveau lien.</>,
  linkWarning: "Toute personne qui possède le lien de la carte peut l’ouvrir. Ne le partagez pas.",
  copyLink: "Copier le lien de la carte", copied: "Lien privé copié.", copyFailed: "Copie impossible. Enregistrez cette page avec votre navigateur.",
  activity: "Activité récente", activityEmpty: "Aucune opération pour le moment. Vos visites apparaîtront ici après confirmation en caisse.",
  endsOn: (date) => `Cette carte prend fin le ${date}.`,
  endsWindow: (points) => `D’ici là, vous pouvez encore cumuler des ${points ? "points" : "tampons"} et utiliser vos récompenses.`,
  levelTitle: (name) => `Votre niveau : ${name}`, noLevel: "Pas encore de niveau",
  levelUntil: (name, until) => `${name} jusqu’au ${until}`, levelUntilRest: ", même sans nouvelle visite.",
  perk: (perk) => `Votre avantage : ${perk}`,
  levelNext: (n, name) => `Encore ${n} visite${n === 1 ? "" : "s"} en 90 jours pour atteindre ${name}.`, levelTop: "Niveau le plus élevé atteint.",
  levelRule: "Le niveau compte vos visites des 90 derniers jours. Sans visite, il redescend ; la date indiquée avec le niveau dit jusqu’à quand il est garanti.",
  challenge: "Défi du mois", challengeDone: "Réussi ! Le bonus a été crédité.", challengeDoneShort: "réussi",
  challengeProgress: (visits, target) => `${visits} visite${visits === 1 ? "" : "s"} sur ${target}`,
  expiryList: "Vos points expirent :",
  winback: (points, bonus, day) => `Bon retour ! Jusqu’au ${day}, votre prochaine visite vous rapporte ${points ? `${bonus} ${bonus === 1 ? "point supplémentaire" : "points supplémentaires"}` : "1 tampon supplémentaire"}.`,
  conditions: "Conditions",
  happyHour: (until: string) => `Points doubles jusqu’à ${until}`, rules: "Règles du programme", news: "Actualités", review: "Ça vous a plu ? Laissez-nous un avis.", terms: "Autres conditions de participation", privacy: "Confidentialité", export: "Exporter les données de ma carte",
  closeCard: "Fermer ma carte", confirmClose: "Confirmer la fermeture définitive", closing: "Fermeture …",
  closeMessage: (wallet) => wallet
    ? "Exportez d’abord les données de votre carte. Après fermeture, ce lien, le QR code et une carte enregistrée dans Wallet ne fonctionneront plus ; le solde ne sera plus utilisable. Les données de contact et de récupération sont supprimées. Les opérations restent provisoirement enregistrées sous un identifiant de carte pseudonyme, jusqu’à la définition d’une règle de conservation vérifiée."
    : "Exportez d’abord les données de votre carte. Après fermeture, ce lien et le QR code ne fonctionneront plus ; le solde ne sera plus utilisable. Les données de contact et de récupération sont supprimées. Les opérations restent provisoirement enregistrées sous un identifiant de carte pseudonyme, jusqu’à la définition d’une règle de conservation vérifiée.",
};

export const copyFor = (locale: "de" | "fr"): Copy => (locale === "fr" ? fr : de);

import { RewardQuestion } from "@/components/owner/program-question";

export const metadata = { title: "Prämie – Loynara" };

export default async function RewardQuestionPage({ params }: { params: Promise<{ reward: string }> }) {
  return <RewardQuestion reward={(await params).reward} />;
}

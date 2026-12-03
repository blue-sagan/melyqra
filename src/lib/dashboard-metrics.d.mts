export interface DashboardActivityPayment {
  amount: number
  status: string
  created_at: string
}

export interface DailyPaymentActivity {
  date: string
  count: number
  successfulAmount: number
}

export function buildDailyActivity(
  payments: readonly DashboardActivityPayment[],
  now?: Date,
  days?: number,
): DailyPaymentActivity[]

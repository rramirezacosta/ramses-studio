export interface ConfirmData {
  title: string
  body: string
  confirmLabel?: string
  action: () => Promise<void>
}

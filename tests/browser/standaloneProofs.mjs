// Keep the payment-history, scanner-voice, scan-review-list, scan-layout, scan-picker-search and scan-verify-swipe browser proofs
// in the shared shard inventory. Each owns its Vite fixture, browser and output folder.
export function browserSuites({ results }) {
  return [
    {
      name: 'payment-history-proof',
      async run() {
        await import('./paymentHistory.mts')
        results.push({ case: 'payment-history-proof', width: 1280 }, { case: 'payment-history-proof', width: 390 })
      },
    },
    {
      name: 'scanner-voice-proof',
      async run() {
        await import('./scannerVoice.mts')
        results.push({ case: 'scanner-voice-proof', width: 1440 }, { case: 'scanner-voice-proof', width: 390 })
      },
    },
    {
      name: 'scan-review-list-proof',
      async run() {
        await import('./scanReviewList.mts')
        results.push({ case: 'scan-review-list-proof', width: 390 }, { case: 'scan-review-list-proof', width: 428 })
      },
    },
    {
      name: 'scan-layout-proof',
      async run() {
        await import('./scanLayout.mts')
        results.push({ case: 'scan-layout-proof', width: 390 }, { case: 'scan-layout-proof', width: 428 }, { case: 'scan-layout-proof', width: 1280 })
      },
    },
    {
      name: 'scan-picker-search-proof',
      async run() {
        await import('./scanPickerSearch.mts')
        results.push({ case: 'scan-picker-search-proof', width: 390 }, { case: 'scan-picker-search-proof', width: 428 }, { case: 'scan-picker-search-proof', width: 1280 })
      },
    },
    {
      name: 'scan-verify-swipe-proof',
      async run() {
        await import('./scanVerifySwipe.mts')
        results.push({ case: 'scan-verify-swipe-proof', width: 390 }, { case: 'scan-verify-swipe-proof', width: 428 })
      },
    },
  ]
}

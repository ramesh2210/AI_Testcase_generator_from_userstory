export interface ZephyrTestCaseInput {
  id: string
  title: string
  steps: string[]
  testData?: string
  expectedResult: string
  category: string
}

export interface ZephyrTestCaseResult {
  id: string
  key?: string
  error?: string
}

export class ZephyrScaleError extends Error {
  constructor(message: string, public status: number) {
    super(message)
  }
}

export function isZephyrScaleConfigured(): boolean {
  return !!process.env.ZEPHYR_SCALE_API_TOKEN?.trim()
}

export class ZephyrScaleClient {
  private readonly baseUrl = (
    process.env.ZEPHYR_BASE_URL?.trim() || 'https://api.zephyrscale.smartbear.com/v2'
  ).replace(/\/+$/, '')
  private readonly token: string

  constructor() {
    const token = process.env.ZEPHYR_SCALE_API_TOKEN?.trim()
    if (!token) throw new ZephyrScaleError('ZEPHYR_SCALE_API_TOKEN is not configured on the server', 503)
    this.token = token
  }

  async createTestCase(projectKey: string, testCase: ZephyrTestCaseInput): Promise<ZephyrTestCaseResult> {
    const created = await this.request<{ key: string }>('/testcases', {
      method: 'POST',
      body: JSON.stringify({
        projectKey,
        name: testCase.title,
        objective: `Category: ${testCase.category}`,
        labels: [testCase.category]
      })
    })

    try {
      await this.request(`/testcases/${encodeURIComponent(created.key)}/teststeps`, {
        method: 'POST',
        body: JSON.stringify({
          mode: 'OVERWRITE',
          items: testCase.steps.map(step => ({
            inline: {
              description: step,
              testData: testCase.testData || '',
              expectedResult: testCase.expectedResult
            }
          }))
        })
      })
    } catch (err) {
      return {
        id: testCase.id,
        key: created.key,
        error: `Created ${created.key}, but could not add its test steps: ${errorMessage(err)}`
      }
    }

    return {
      id: testCase.id,
      key: created.key
    }
  }

  private async request<T = unknown>(path: string, init: RequestInit): Promise<T> {
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        signal: AbortSignal.timeout(20_000)
      })
    } catch (err) {
      throw new ZephyrScaleError(`Could not reach Zephyr Scale: ${errorMessage(err)}`, 502)
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let detail = text.slice(0, 300)
      try {
        const data = JSON.parse(text)
        detail = data.message || data.error || detail
      } catch {
        // Keep the response text when Zephyr does not return JSON.
      }
      if (response.status === 401 || response.status === 403) {
        throw new ZephyrScaleError('Zephyr Scale rejected the API token or the account lacks permission.', response.status)
      }
      throw new ZephyrScaleError(detail || `Zephyr Scale error ${response.status}`, response.status)
    }

    if (response.status === 204) return undefined as T
    return response.json() as Promise<T>
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

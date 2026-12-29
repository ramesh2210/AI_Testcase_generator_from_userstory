import express from 'express'
import { z } from 'zod'
import { JiraClient, JiraError, isJiraEnabled } from '../jira/jiraClient'
import { isZephyrScaleConfigured, ZephyrScaleClient, ZephyrScaleError } from '../jira/zephyrScaleClient'

export const jiraRouter = express.Router()

const CredentialsSchema = z.object({
  email: z.string().trim().email('A valid email is required'),
  baseUrl: z.string().trim().min(1, 'Jira URL is required')
})

const StoriesSchema = CredentialsSchema.extend({
  projectKey: z.string().trim().min(1, 'Project key is required')
})

const PublishTestCasesSchema = z.object({
  projectKey: z.string().trim().regex(/^[A-Za-z0-9_]+$/, 'Invalid project key'),
  cases: z.array(z.object({
    id: z.string().trim().min(1),
    title: z.string().trim().min(1).max(255),
    steps: z.array(z.string().trim().min(1)).min(1).max(50),
    testData: z.string().optional(),
    expectedResult: z.string().trim().min(1),
    category: z.string().trim().min(1)
  })).min(1).max(50)
})

// Every Jira route is unavailable unless JIRA_API_KEY is configured
jiraRouter.use((_req, res, next) => {
  if (!isJiraEnabled()) {
    res.status(404).json({ error: 'Jira integration is not configured (JIRA_API_KEY missing in .env)' })
    return
  }
  next()
})

function handleError(res: express.Response, err: unknown) {
  if (err instanceof JiraError || err instanceof ZephyrScaleError) {
    res.status(err.status >= 400 && err.status < 600 ? err.status : 502).json({ error: err.message })
    return
  }
  console.error('Jira route error:', err)
  res.status(500).json({ error: 'Unexpected error talking to Jira' })
}

function parse<T>(schema: z.ZodType<T>, body: unknown, res: express.Response): T | undefined {
  const result = schema.safeParse(body)
  if (!result.success) {
    res.status(400).json({ error: result.error.issues.map(i => i.message).join(', ') })
    return undefined
  }
  return result.data
}

/** Validate credentials and return the Jira user. */
jiraRouter.post('/connect', async (req, res) => {
  const creds = parse(CredentialsSchema, req.body, res)
  if (!creds) return
  try {
    const client = new JiraClient(creds)
    const me = await client.myself()
    res.json({ connected: true, baseUrl: client.url, user: { displayName: me.displayName, email: me.emailAddress } })
  } catch (err) {
    handleError(res, err)
  }
})

jiraRouter.post('/projects', async (req, res) => {
  const creds = parse(CredentialsSchema, req.body, res)
  if (!creds) return
  try {
    const projects = await new JiraClient(creds).listProjects()
    res.json({ projects })
  } catch (err) {
    handleError(res, err)
  }
})

jiraRouter.post('/stories', async (req, res) => {
  const body = parse(StoriesSchema, req.body, res)
  if (!body) return
  try {
    const stories = await new JiraClient(body).listStories(body.projectKey)
    res.json({ stories })
  } catch (err) {
    handleError(res, err)
  }
})

jiraRouter.post('/publish-test-cases', async (req, res) => {
  const body = parse(PublishTestCasesSchema, req.body, res)
  if (!body) return
  if (!isZephyrScaleConfigured()) {
    res.status(503).json({ error: 'Zephyr Scale is not configured (ZEPHYR_SCALE_API_TOKEN missing in backend .env)' })
    return
  }

  const client = new ZephyrScaleClient()
  const results = []
  for (const testCase of body.cases) {
    try {
      results.push(await client.createTestCase(body.projectKey, testCase))
    } catch (err) {
      results.push({
        id: testCase.id,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  res.json({
    results,
    created: results.filter(result => result.key && !result.error).length,
    failed: results.filter(result => result.error).length
  })
})

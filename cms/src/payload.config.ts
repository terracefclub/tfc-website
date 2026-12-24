import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConfig } from 'payload'
import { Events } from './collections/Events'
import { Initiatives } from './collections/Initiatives'
import { Media } from './collections/Media'
import { Menus } from './collections/Menus'
import { Newsletters } from './collections/Newsletters'
import { Redirects } from './collections/Redirects'
import { Pages, Posts } from './collections/Posts'
import { Users } from './collections/Users'
import { WpImportJournal, WpImportRuns } from './collections/WpImport'
import { Members } from './collections/Members'
import { communityCollections } from './community/collections'
import { editorialEndpoints } from './auth/editorial'
import { lifecycleCollections } from './lifecycle/collections'
import { rosterCollections } from './lifecycle/roster-collections'
import { lifecycleEndpoints } from './lifecycle/endpoints'
import { cmsRuntimeOrigin } from './runtime-policy'
import { useLocalJSONFields } from './components/local-json-config'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const origin = cmsRuntimeOrigin()

if (!process.env.PAYLOAD_SECRET || !process.env.DATABASE_URI) {
  throw new Error('PAYLOAD_SECRET and DATABASE_URI are required. Run tools/local-up for local development.')
}

export default buildConfig({
  secret: process.env.PAYLOAD_SECRET,
  serverURL: origin,
  // Defense in depth: nothing here uses GraphQL, and the REST routes carry the access rules we test.
  graphQL: { disable: true },
  admin: {
    user: Users.slug,
    // Use Payload's built-in avatar so the admin never sends an email hash to Gravatar.
    avatar: 'default',
    importMap: { baseDir: path.resolve(dirname) },
    components: {
      beforeLogin: ['/components/EditorialLogin#EditorialLogin'], logout: { Button: '/components/EditorialLogin#EditorialLogout' },
    },
  },
  endpoints: [...editorialEndpoints, ...lifecycleEndpoints],
  editor: lexicalEditor(),
  db: postgresAdapter({ pool: { connectionString: process.env.DATABASE_URI }, push: false }),
  collections: [Users, Members, Media, Events, Newsletters, Initiatives, Redirects, Posts, Pages, Menus, WpImportRuns, WpImportJournal, ...communityCollections, ...lifecycleCollections, ...rosterCollections],
  typescript: { outputFile: path.resolve(dirname, '../payload-types.ts') },
  cors: [origin],
  csrf: [origin],
}).then(useLocalJSONFields)

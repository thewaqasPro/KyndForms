import { LayoutProps } from '@heyooo-inc/react-router'
import { createElement } from 'react'
import { Navigate } from 'react-router-dom'

import { hasInvitationCookie } from '@/utils'

import { isRegistrationDisabled } from '@/consts'
import { AuthLayout } from '@/layouts/Auth'

import { page } from './page'

function workspaceLayout(name: 'BaseLayout' | 'WorkspaceGuard' | 'WorkspaceLayout') {
  return page<LayoutProps>(async () => ({
    default: (await import('@/layouts/Workspace'))[name]
  }))
}

const BaseLayout = workspaceLayout('BaseLayout')
const WorkspaceGuard = workspaceLayout('WorkspaceGuard')
const WorkspaceLayout = workspaceLayout('WorkspaceLayout')
const AdminSettings = page(() => import('@/pages/admin/Settings'))
const AdminStatus = page(() => import('@/pages/admin/SystemStatus'))
const AdminUsers = page(() => import('@/pages/admin/Users'))
const ForgotPassword = page(() => import('@/pages/auth/ForgotPassword'))
const Login = page(() => import('@/pages/auth/Login'))
const OAuth = page(() => import('@/pages/auth/OAuth'))
const ResetPassword = page(() => import('@/pages/auth/ResetPassword'))
const SignUp = page(() => import('@/pages/auth/SignUp'))
const VerifyEmail = page(() => import('@/pages/auth/VerifyEmail'))
const FormAnalytics = page(() => import('@/pages/form/Analytics'))
const FormBuilder = page(() => import('@/pages/form/Builder'))
const FormLogs = page(() => import('@/pages/form/DeliveryLogs'))
const FormIntegrations = page(() => import('@/pages/form/Integrations'))
const FormRender = page(() => import('@/pages/form/Render'))
const FormSettings = page(() => import('@/pages/form/Settings'))
const FormShare = page(() => import('@/pages/form/Share'))
const FormSubmissions = page(() => import('@/pages/form/Submissions'))
const ProjectForms = page(() => import('@/pages/project/Forms'))
const ProjectMembers = page(() => import('@/pages/project/Members'))
const ProjectTrash = page(() => import('@/pages/project/Trash'))
const CreateWorkspace = page(() => import('@/pages/workspace/Create'))
const WorkspaceDashboard = page(() => import('@/pages/workspace/Dashboard'))
const WorkspaceInvitation = page(() => import('@/pages/workspace/Invitation'))
const WorkspaceMembers = page(() => import('@/pages/workspace/Members'))
const WorkspaceSettings = page(() => import('@/pages/workspace/Settings'))

const SignUpRoute = () =>
  isRegistrationDisabled() && !hasInvitationCookie()
    ? createElement(Navigate, { to: '/login', replace: true })
    : createElement(SignUp)

const routes = [
  {
    path: '/login',
    component: Login,
    layout: AuthLayout,
    options: {
      title: 'login.title'
    }
  },
  {
    path: '/sign-up',
    component: SignUpRoute,
    layout: AuthLayout,
    options: {
      title: 'signUp.title'
    }
  },
  {
    path: '/forgot-password',
    component: ForgotPassword,
    layout: AuthLayout,
    options: {
      title: 'forgotPassword.title'
    }
  },
  {
    path: '/reset-password',
    component: ResetPassword,
    layout: AuthLayout,
    options: {
      title: 'resetPassword.title'
    }
  },
  {
    path: '/verify-email',
    component: VerifyEmail,
    layout: BaseLayout,
    options: {
      title: 'verifyEmail.title',
      loginRequired: true
    }
  },
  {
    path: '/oauth/authorize',
    component: OAuth,
    layout: BaseLayout,
    options: {
      title: 'oauth.title',
      loginRequired: true
    }
  },
  {
    path: '/',
    layout: WorkspaceGuard,
    component: () => null,
    options: {
      loginRequired: true,
      isHomePage: true
    }
  },
  {
    path: '/workspace/create',
    layout: BaseLayout,
    component: CreateWorkspace,
    options: {
      loginRequired: true
    }
  },
  {
    path: '/workspace/:workspaceId',
    layout: WorkspaceLayout,
    component: WorkspaceDashboard,
    options: {
      loginRequired: true
    }
  },
  {
    path: '/workspace/:workspaceId/invitation/:code',
    layout: AuthLayout,
    component: WorkspaceInvitation,
    options: {
      loginRequired: false,
      title: 'workspace.invitation.title'
    }
  },
  {
    path: '/workspace/:workspaceId/members',
    layout: WorkspaceLayout,
    component: WorkspaceMembers,
    options: {
      loginRequired: true,
      title: 'members.title'
    }
  },
  {
    path: '/workspace/:workspaceId/settings',
    layout: WorkspaceLayout,
    component: WorkspaceSettings,
    options: {
      loginRequired: true,
      title: 'form.settings.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId',
    layout: WorkspaceLayout,
    component: ProjectForms,
    options: {
      projectShell: true,
      loginRequired: true,
      title: 'project.forms.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/trash',
    layout: WorkspaceLayout,
    component: ProjectTrash,
    options: {
      projectShell: true,
      loginRequired: true,
      title: 'project.trash.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/members',
    layout: WorkspaceLayout,
    component: ProjectMembers,
    options: {
      projectShell: true,
      loginRequired: true,
      title: 'project.members.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/form/:formId/analytics',
    layout: WorkspaceLayout,
    component: FormAnalytics,
    options: {
      formShell: true,
      loginRequired: true,
      title: 'form.analytics.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/form/:formId/submissions',
    layout: WorkspaceLayout,
    component: FormSubmissions,
    options: {
      formShell: true,
      loginRequired: true,
      title: 'form.submissions.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/form/:formId/integrations',
    layout: WorkspaceLayout,
    component: FormIntegrations,
    options: {
      formShell: true,
      loginRequired: true,
      title: 'form.integrations.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/form/:formId/logs',
    layout: WorkspaceLayout,
    component: FormLogs,
    options: {
      formShell: true,
      loginRequired: true,
      title: 'form.logs.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/form/:formId/share',
    layout: WorkspaceLayout,
    component: FormShare,
    options: {
      formShell: true,
      loginRequired: true,
      title: 'form.share.title'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/form/:formId/settings',
    layout: WorkspaceLayout,
    component: FormSettings,
    options: {
      formShell: true,
      loginRequired: true,
      title: 'form.settings.title',
      className: '[&_[data-slot=layout-container]]:!pb-0'
    }
  },
  {
    path: '/workspace/:workspaceId/project/:projectId/form/:formId/create',
    component: FormBuilder,
    options: {
      loginRequired: true,
      title: 'form.builder.title'
    }
  },
  {
    path: '/form/:formId',
    component: FormRender,
    options: {
      loginRequired: false,
      title: 'form.render.title'
    }
  },
  {
    path: '/admin',
    component: () => createElement(Navigate, { to: '/admin/settings', replace: true }),
    options: {
      loginRequired: true
    }
  },
  {
    path: '/admin/settings',
    component: AdminSettings,
    options: {
      loginRequired: true,
      title: 'Admin Settings'
    }
  },
  {
    path: '/admin/status',
    component: AdminStatus,
    options: {
      loginRequired: true,
      title: 'System Status'
    }
  },
  {
    path: '/admin/users',
    component: AdminUsers,
    options: {
      loginRequired: true,
      title: 'Admin Users'
    }
  }
]

export default routes

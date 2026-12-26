import { ComponentType, Suspense, lazy } from 'react'

import { Loader } from '@/components/Loader'

/** Downloads the code of a page when it is opened for the first time. */
export function page<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>
): ComponentType<P> {
  const Page = lazy(load) as unknown as ComponentType<P>

  return function LazyPage(props: P) {
    return (
      <Suspense
        fallback={
          <div className="flex min-h-[50vh] items-center justify-center">
            <Loader />
          </div>
        }
      >
        <Page {...props} />
      </Suspense>
    )
  }
}

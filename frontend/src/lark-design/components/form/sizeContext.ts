import { createContext, useContext } from 'react'

export type FieldSize = 'sm' | 'md' | 'lg'

export const FieldSizeContext = createContext<FieldSize | undefined>(undefined)

export function useFieldSize(size?: FieldSize): FieldSize {
  const inherited = useContext(FieldSizeContext)
  return size ?? inherited ?? 'md'
}

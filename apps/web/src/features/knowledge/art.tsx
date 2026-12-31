import { useId } from 'react'

export const titles = {
  HOSPITAL: '医院公共',
  DEPARTMENT: '科室资料',
  MEDICAL: '医疗知识',
  NURSING: '护理知识',
  BILLING: '收费制度',
  PATIENT_SERVICE: '患者服务',
}
export type Template = keyof typeof titles
export const types = Object.keys(titles) as Template[]
export const tones = ['#8461ee', '#3287ea', '#5253df', '#c76ad8', '#457edf', '#21a6c9']

// 玻璃图形按视图缩放，每个实例独立引用渐变，避免多张卡片共用错误的颜色。
export function Art({ kind }: { kind: Template | 'BOOK' | 'HERO' }) {
  const id = 'kb' + useId().replace(/[^a-z0-9]/gi, '')
  const i = types.indexOf(kind as Template)
  const color = tones[i] ?? '#5551e3'
  const glass = 'url(#' + id + 'g)',
    paper = 'url(#' + id + 'p)',
    deep = 'url(#' + id + 'd)'
  const star = (
    <path d="M0 -10 Q1 -1 9 0 Q1 1 0 10 Q-1 1 -9 0 Q-1 -1 0 -10" fill={paper} stroke="white" />
  )
  const cross = (
    <path
      d="M-4 -12H4V-4H12V4H4V12H-4V4H-12V-4H-4Z"
      fill="white"
      stroke="white"
      strokeWidth="2.5"
      strokeLinejoin="round"
    />
  )
  return (
    <svg aria-hidden="true" viewBox="0 0 128 110" fill="none" className="kb-art">
      <defs>
        <linearGradient id={id + 'g'} x2=".75" y2="1">
          <stop stopColor="white" />
          <stop offset=".22" stopColor={color} stopOpacity=".37" />
          <stop offset=".66" stopColor={color} stopOpacity=".8" />
          <stop offset="1" stopColor={color} />
        </linearGradient>
        <linearGradient id={id + 'p'} x2=".4" y2="1">
          <stop stopColor="white" />
          <stop offset=".5" stopColor="#fafaff" />
          <stop offset="1" stopColor={color} stopOpacity=".27" />
        </linearGradient>
        <linearGradient id={id + 'd'} x2=".95" y2=".8">
          <stop stopColor={color} />
          <stop offset="1" stopColor="#3522b5" />
        </linearGradient>
      </defs>
      <ellipse
        cx="65"
        cy="94"
        rx="41"
        ry="5"
        fill={color}
        opacity=".24"
        style={{ filter: 'blur(4px)' }}
      />
      <g stroke="white" strokeWidth="1.4" strokeLinejoin="round">
        {kind === 'BOOK' && (
          <>
            <path
              d="M64 35Q40 17 5 23L6 91Q37 87 64 103Q91 87 122 91L123 23Q90 16 64 35"
              fill={deep}
            />
            <path
              d="M64 27Q36 6 12 13L13 81Q40 78 64 96Q88 78 115 81L116 13Q90 7 64 27Z"
              fill={glass}
            />
            <path d="M64 27V95" strokeWidth="4" />
            <g transform="translate(37 49) scale(1.2)">{cross}</g>
            <path d="M77 40L102 33M77 54L98 48M77 68L91 64" strokeWidth="5" strokeLinecap="round" />
            <g transform="translate(108 15) scale(1.45)">{star}</g>
          </>
        )}
        {(kind === 'HERO' || kind === 'DEPARTMENT') && (
          <g transform={kind === 'HERO' ? 'rotate(8 62 59)' : 'rotate(-4 62 59)'}>
            <path
              d="M19 84L24 25Q25 17 34 17H55L66 26H109Q116 26 115 37L109 88Q108 95 99 95H30Z"
              fill={deep}
            />
            <rect x="39" y="8" width="60" height="72" rx="6" fill={paper} transform="skewX(-7)" />
            <path
              d="M47 21H80M45 30H70"
              stroke={color}
              strokeWidth="4"
              opacity=".37"
              strokeLinecap="round"
            />
            <path
              d="M20 92L10 47Q9 37 18 37H87Q97 37 99 47L109 90Q109 96 101 96H27Q21 96 20 92Z"
              fill={glass}
            />
            <path d="M14 45L24 88Q25 92 32 92H98" opacity=".53" />
            {kind === 'HERO' && (
              <g transform="translate(60 66)">
                <path d="M-5 -15H5V-5H15V5H5V15H-5V5H-15V-5H-5Z" fill="#65ccff" strokeWidth="2" />
              </g>
            )}
          </g>
        )}
        {kind === 'HOSPITAL' && (
          <>
            <path d="M12 94V53L116 48V94Z" fill={glass} />
            <rect x="36" y="23" width="56" height="72" rx="4" fill={paper} />
            <rect x="49" y="5" width="30" height="30" rx="6" fill={glass} />
            <g transform="translate(64 20) scale(.67)">{cross}</g>
            {[21, 45, 59, 73, 98].map((x) => (
              <path
                key={x}
                d={`M${x} 61h9v10h-9zM${x} ${x === 21 || x === 98 ? 77 : 44}h9v10h-9z`}
                fill={glass}
              />
            ))}
            <path d="M52 95V77H76V95M64 77V95" fill={deep} />
            <rect x="6" y="93" width="116" height="5" rx="2" fill={paper} />
          </>
        )}
        {kind === 'MEDICAL' && (
          <>
            <path
              d="M49 65C27 65 8 11 36 14M49 65C73 65 87 11 65 14M49 65C43 106 98 104 98 63"
              stroke={color}
              strokeWidth="8"
              strokeLinecap="round"
            />
            <path
              d="M48 63C27 63 8 10 36 13M48 63C73 63 87 10 65 13M48 63C43 103 96 103 96 63"
              strokeWidth="2"
              opacity=".78"
            />
            {[37, 63].map((x) => (
              <circle key={x} cx={x} cy="14" r="6" fill={deep} />
            ))}
            <circle cx="98" cy="54" r="16" fill={glass} />
            <circle cx="98" cy="54" r="11" fill={paper} />
          </>
        )}
        {kind === 'NURSING' && (
          <>
            <path
              d="M64 96C-35 38 41 -13 64 29C95 -12 156 42 64 96Z"
              fill={glass}
              strokeWidth="2"
            />
            <path d="M26 40Q29 23 43 24" strokeWidth="4" strokeLinecap="round" opacity=".7" />
            <path
              d="M27 54H43L49 45L55 66L65 35L71 61L79 49L84 54H101"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          </>
        )}
        {kind === 'BILLING' && (
          <>
            <path d="M45 19H100L104 40H83Z" fill={glass} />
            <path
              d="M13 89Q32 66 31 29Q31 15 44 15H99Q86 17 86 34Q86 75 69 94L59 86L49 93L39 86L29 93L22 86Z"
              fill={paper}
            />
            <path
              d="M43 34H72M41 45H69M39 56H58"
              stroke={color}
              opacity=".62"
              strokeWidth="4"
              strokeLinecap="round"
            />
            {[83, 75, 67].map((y) => (
              <g key={y}>
                <path d={`M76 ${y}v8a18 6 0 0 0 36 0v-8Z`} fill={glass} />
                <ellipse cx="94" cy={y} rx="18" ry="6" fill={paper} />
              </g>
            ))}
          </>
        )}
        {kind === 'PATIENT_SERVICE' && (
          <>
            <path
              d="M53 38V23Q53 10 67 10H96Q110 10 110 24Q110 37 97 37H75L63 46V37Z"
              fill={glass}
            />
            {[69, 81, 93].map((x) => (
              <circle key={x} cx={x} cy="24" r="2.5" fill="white" />
            ))}
            <circle cx="39" cy="51" r="15" fill={glass} />
            <path d="M9 93Q12 62 39 66Q65 66 69 93Z" fill={glass} />
            <circle cx="89" cy="59" r="13" fill={glass} />
            <path d="M61 95Q64 71 89 72Q111 72 116 95Z" fill={glass} />
          </>
        )}
        {kind === 'HERO' && (
          <>
            <g transform="translate(10 25) scale(.85)">{star}</g>
            <g transform="translate(117 12) scale(.5)">{star}</g>
          </>
        )}
      </g>
    </svg>
  )
}

import Link from "next/link";
import type { ReactNode } from "react";

export function SiteHeader({
    homeHref = "/",
    children,
}: {
    homeHref?: string;
    children?: ReactNode;
}) {
    return (
        <header className="border-b-2 border-[#241B2F]">
            <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8">

                <Link href={homeHref} className="group flex items-center gap-3">

                    <div className="relative flex h-11 w-11 rotate-[-6deg] items-center justify-center bg-[#D7F36A] transition duration-300 group-hover:rotate-6 group-hover:scale-110">
                        <span className="font-display text-2xl font-bold">
                            M
                        </span>
                    </div>

                    <div>
                        <p className="font-display text-2xl font-bold tracking-tight">
                            MiniRead
                        </p>

                        <p className="text-[9px] font-bold uppercase tracking-[0.28em]">
                            News without noise
                        </p>
                    </div>

                </Link>

                {children}

            </div>
        </header>
    );
}

export function SiteFooter() {
    return (
        <footer className="border-t-2 border-[#241B2F]">

            <div className="mx-auto flex max-w-7xl flex-col gap-3 px-5 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-8">

                <div>

                    <p className="font-display text-xl font-bold">
                        MiniRead
                    </p>

                    <p className="mt-1 text-[9px] font-bold uppercase tracking-[0.25em] text-[#8A818A]">
                        News without noise
                    </p>

                </div>

                <p className="text-[10px] font-bold uppercase tracking-widest text-[#8A818A]">
                    © 2026 MiniRead
                </p>

            </div>

        </footer>
    );
}

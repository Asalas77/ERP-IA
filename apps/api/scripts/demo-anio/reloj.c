#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
/* Suma a la hora real los segundos (entero de 64 bits) guardados en /reloj/desfase. Solo CLOCK_REALTIME. */
static volatile long long *d; static int listo;
static int (*cg)(clockid_t, struct timespec *);
static void ini(void){ if(listo) return; cg=dlsym(RTLD_NEXT,"clock_gettime"); int f=open("/reloj/desfase",O_RDONLY); if(f>=0){ void*p=mmap(0,4096,PROT_READ,MAP_SHARED,f,0); if(p!=MAP_FAILED) d=p; close(f);} listo=1; }
int clock_gettime(clockid_t c, struct timespec *t){ ini(); int r=cg(c,t); if(!r&&d&&(c==CLOCK_REALTIME||c==CLOCK_REALTIME_COARSE)) t->tv_sec+=*d; return r; }
int gettimeofday(struct timeval *t, void *z){ struct timespec s; clock_gettime(CLOCK_REALTIME,&s); if(t){t->tv_sec=s.tv_sec;t->tv_usec=s.tv_nsec/1000;} return 0; }
time_t time(time_t *t){ struct timespec s; clock_gettime(CLOCK_REALTIME,&s); if(t)*t=s.tv_sec; return s.tv_sec; }

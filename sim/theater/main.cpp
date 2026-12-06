#include "world.hpp"
#include <chrono>
#include <iostream>
#include <poll.h>
#include <thread>
#include <unistd.h>

int main(int argc,char** argv) {
    long steps=-1;
    if(argc==3 && std::string(argv[1])=="--steps") {
        try { size_t used; const std::string raw=argv[2]; steps=std::stol(raw,&used); if(steps<0 || used!=raw.size()) return 2; }
        catch(...) { return 2; }
    } else if(argc!=1) return 2;
    theater::World world;
    const auto applyLine=[&](const std::string& line) {
        try { world.command(theater::Json::parse(line)); }
        catch(const std::exception& e) { std::cout<<theater::Json{{"type","error"},{"message",e.what()}}.dump()<<std::endl; }
    };
    // A finite run consumes its complete command batch before advancing time.
    // Pipe chunk boundaries must not change when a large terrain config loads.
    if(steps>=0) {
        std::string line;
        while(std::getline(std::cin,line)) applyLine(line);
    }
    std::string buffer;
    auto deadline=std::chrono::steady_clock::now();
    for(long wallTick=0;steps<0 || wallTick<steps;++wallTick) {
        pollfd fd{STDIN_FILENO,POLLIN,0};
        if(steps<0 && poll(&fd,1,0)>0 && (fd.revents&(POLLIN|POLLHUP))) {
            char chunk[65536]; const auto n=read(STDIN_FILENO,chunk,sizeof(chunk));
            if(n<=0 && steps<0) break;
            if(n>0) buffer.append(chunk,static_cast<size_t>(n));
            size_t end;
            while((end=buffer.find('\n'))!=std::string::npos) {
                applyLine(buffer.substr(0,end));
                buffer.erase(0,end+1);
            }
        }
        if(world.running) for(int i=0;i<world.rate;++i) world.step();
        if(wallTick%5==0) std::cout<<world.snapshot().dump()<<std::endl;
        if(steps<0) { deadline+=std::chrono::milliseconds(20); std::this_thread::sleep_until(deadline); }
    }
}
